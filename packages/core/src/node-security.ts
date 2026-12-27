/**
 * Node.js DNS Resolution Guard & Connect-Time IP-Pinned Fetcher (node-security.ts)
 *
 * Exported ONLY via `@agentlens/core/build` (never from `@agentlens/core` root)
 * so Edge Workers, Studio browser bundles, and MV3 extensions keep zero `node:*` imports.
 */

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import type { Readable, Transform } from 'node:stream';
import {
  isSafePublicHostname,
  safeFetchWithGuards,
  type SafeFetchOptions,
  type SafeFetchResult,
} from './security.js';

export interface DnsLookupRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupRecord[]>;

export interface ResolveHostnameOptions {
  allowPrivate?: boolean;
  lookupFn?: DnsLookupFn;
}

export const DEFAULT_MAX_NODE_FETCH_BYTES = 10 * 1024 * 1024;

export interface PinnedFetchOptions {
  allowPrivate?: boolean;
  lookupFn?: DnsLookupFn;
  /** Maximum permitted decompressed response body size in bytes (default: 10 MB). */
  maxBytes?: number;
}

export interface SafeNodeFetchOptions extends SafeFetchOptions {
  lookupFn?: DnsLookupFn;
  /** Maximum permitted decompressed response body size in bytes (default: 10 MB). */
  maxBytes?: number;
}

export async function defaultDnsLookup(hostname: string): Promise<DnsLookupRecord[]> {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({
    address: record.address,
    family: record.family,
  }));
}

function normalizeHostForIpCheck(rawHostname: string): string {
  return rawHostname
    .trim()
    .replace(/\.+$/, '')
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.+$/, '');
}

/**
 * Resolves all A/AAAA addresses for `hostname` and rejects immediately if ANY
 * resolved address falls in a private, loopback, or reserved range (unless `allowPrivate: true`).
 */
export async function resolveAndValidateHostnameIps(
  rawHostname: string,
  options: ResolveHostnameOptions = {}
): Promise<DnsLookupRecord[]> {
  const allowPrivate = options.allowPrivate ?? false;
  const cleaned = normalizeHostForIpCheck(rawHostname);

  if (!cleaned) {
    throw new Error('Hostname cannot be empty.');
  }
  if (cleaned.includes('%')) {
    throw new Error(`Zone-scoped IPv6 hostnames are not permitted: "${rawHostname}".`);
  }

  const ipFamily = net.isIP(cleaned);
  if (ipFamily === 4 || ipFamily === 6) {
    if (!allowPrivate && !isSafePublicHostname(cleaned)) {
      throw new Error(`Refusing connection to non-public IP address "${cleaned}".`);
    }
    return [{ address: cleaned, family: ipFamily }];
  }

  if (!allowPrivate && !isSafePublicHostname(cleaned)) {
    throw new Error(`Private, localhost, or internal hostname cannot be fetched: "${cleaned}".`);
  }

  const lookupFn = options.lookupFn ?? defaultDnsLookup;
  const records = await lookupFn(cleaned);
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for "${cleaned}".`);
  }

  if (!allowPrivate) {
    for (const record of records) {
      if (!isSafePublicHostname(record.address)) {
        throw new Error(
          `DNS resolution for "${cleaned}" yielded blocked private or reserved IP "${record.address}".`
        );
      }
    }
  }

  return records;
}

function toNodeHeaders(
  urlObj: URL,
  inputHeaders: Headers
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  inputHeaders.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'host') return;
    const existing = out[lower];
    if (existing === undefined) {
      out[lower] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      out[lower] = [existing, value];
    }
  });
  out['host'] = urlObj.host;
  if (out['accept-encoding'] === undefined) {
    out['accept-encoding'] = 'gzip, deflate, br';
  }
  return out;
}

function toWebHeaders(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined || key.startsWith(':')) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.append(key, value);
    }
  }
  return headers;
}

function createAbortError(signal?: AbortSignal | null): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  return new DOMException('The operation was aborted.', 'AbortError');
}

function createDecodedWebStream(
  res: http.IncomingMessage,
  contentEncoding: string | undefined,
  signal?: AbortSignal | null,
  maxBytes: number = DEFAULT_MAX_NODE_FETCH_BYTES
): ReadableStream<Uint8Array> {
  const hasByteLimit = Number.isFinite(maxBytes) && maxBytes >= 0;
  const zlibOpts = hasByteLimit ? { maxOutputLength: maxBytes } : undefined;
  const normalizedEncoding = (contentEncoding ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  let decompressor: Transform | null = null;
  if (normalizedEncoding === 'gzip' || normalizedEncoding === 'x-gzip') {
    decompressor = zlib.createGunzip(zlibOpts);
  } else if (normalizedEncoding === 'deflate') {
    decompressor = zlib.createInflate(zlibOpts);
  } else if (normalizedEncoding === 'br') {
    decompressor = zlib.createBrotliDecompress(zlibOpts);
  }

  const outputStream: Readable = decompressor ? res.pipe(decompressor) : res;
  let closed = false;
  let decompressedBytes = 0;
  let onAbort: (() => void) | null = null;

  const cleanup = () => {
    closed = true;
    if (onAbort && signal) {
      signal.removeEventListener('abort', onAbort);
    }
  };

  const destroyStreams = (err?: Error) => {
    res.destroy(err);
    if (decompressor && !decompressor.destroyed) {
      decompressor.destroy(err);
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        const err = createAbortError(signal);
        if (!closed) {
          closed = true;
          try {
            controller.error(err);
          } catch {
            // ignore closed stream
          }
        }
        destroyStreams(err);
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (decompressor) {
        res.on('error', (err) => {
          if (!decompressor.destroyed) {
            decompressor.destroy(err);
          }
        });
      }

      outputStream.on('data', (chunk: Buffer | Uint8Array | string) => {
        if (closed) return;
        const bytes =
          typeof chunk === 'string'
            ? Buffer.from(chunk, 'utf8')
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        if (bytes.byteLength > 0) {
          if (hasByteLimit) {
            decompressedBytes += bytes.byteLength;
            if (decompressedBytes > maxBytes) {
              const sizeErr = new Error(
                `Upstream response exceeds maximum allowed size (${maxBytes} bytes).`
              );
              cleanup();
              destroyStreams(sizeErr);
              try {
                controller.error(sizeErr);
              } catch {
                // ignore closed stream
              }
              return;
            }
          }
          controller.enqueue(bytes);
          if ((controller.desiredSize ?? 1) <= 0) {
            outputStream.pause();
          }
        }
      });

      outputStream.on('end', () => {
        if (closed) return;
        cleanup();
        try {
          controller.close();
        } catch {
          // ignore
        }
      });

      outputStream.on('error', (err) => {
        if (closed) return;
        cleanup();
        destroyStreams(err);
        const errCode = (err as NodeJS.ErrnoException | undefined)?.code;
        const normalizedErr =
          hasByteLimit &&
          (errCode === 'ERR_BUFFER_TOO_LARGE' ||
            errCode === 'ERR_ZLIB_MAX_OUTPUT_LENGTH' ||
            /maxOutputLength|too large/i.test(err.message))
            ? new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`)
            : err;
        try {
          controller.error(normalizedErr);
        } catch {
          // ignore
        }
      });
    },
    pull() {
      if (!closed) {
        outputStream.resume();
      }
    },
    cancel(reason) {
      const err = reason instanceof Error ? reason : undefined;
      cleanup();
      destroyStreams(err);
    },
  });
}

/**
 * Returns a Web-compatible `fetch` function that validates DNS resolution and pins
 * the verified IP(s) directly into Node `http.request`/`https.request` `lookup`
 * while preserving `Host` headers and TLS SNI certificates.
 */
export function createPinnedFetch(options: PinnedFetchOptions = {}): typeof fetch {
  return async function pinnedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const urlObj = new URL(rawUrl);

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      throw new Error(`Unsupported protocol for pinned fetch: ${urlObj.protocol}`);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((val, key) => mergedHeaders.set(key, val));
    }

    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const verifiedRecords = await resolveAndValidateHostnameIps(urlObj.hostname, {
      allowPrivate: options.allowPrivate,
      lookupFn: options.lookupFn,
    });
    const primary = verifiedRecords[0]!;
    const rawHostname = normalizeHostForIpCheck(urlObj.hostname);

    const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (
      _hostname,
      lookupOpts,
      cb
    ) => {
      const reqFamily =
        typeof lookupOpts === 'object' && lookupOpts !== null && typeof lookupOpts.family === 'number'
          ? lookupOpts.family
          : 0;
      const wantAll =
        typeof lookupOpts === 'object' && lookupOpts !== null && lookupOpts.all === true;
      const candidates =
        reqFamily === 4 || reqFamily === 6
          ? verifiedRecords.filter((r) => r.family === reqFamily)
          : verifiedRecords;
      const selected = candidates.length > 0 ? candidates : verifiedRecords;
      const chosen = selected[0] ?? primary;

      queueMicrotask(() => {
        if (wantAll) {
          (
            cb as unknown as (
              err: NodeJS.ErrnoException | null,
              addresses: Array<{ address: string; family: number }>
            ) => void
          )(
            null,
            selected.map((r) => ({ address: r.address, family: r.family }))
          );
        } else {
          cb(null, chosen.address, chosen.family);
        }
      });
    };

    let requestBody: Uint8Array | undefined;
    const rawBody = init?.body;
    if (rawBody !== undefined && rawBody !== null) {
      if (typeof rawBody === 'string') {
        requestBody = Buffer.from(rawBody, 'utf8');
      } else if (rawBody instanceof ArrayBuffer) {
        requestBody = new Uint8Array(rawBody);
      } else if (ArrayBuffer.isView(rawBody)) {
        requestBody = new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
      } else {
        requestBody = new Uint8Array(await new Response(rawBody).arrayBuffer());
      }
    }

    const nodeHeaders = toNodeHeaders(urlObj, mergedHeaders);
    const transport = urlObj.protocol === 'https:' ? https : http;
    const port = urlObj.port
      ? Number(urlObj.port)
      : urlObj.protocol === 'https:'
        ? 443
        : 80;

    return await new Promise<Response>((resolve, reject) => {
      let settled = false;

      const onAbort = () => {
        const err = createAbortError(signal);
        if (!settled) {
          settled = true;
          reject(err);
        }
        req.destroy(err);
      };

      const cleanupListeners = () => {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const requestOptions: https.RequestOptions = {
        protocol: urlObj.protocol,
        hostname: rawHostname,
        port,
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers: nodeHeaders,
        lookup: pinnedLookup,
        ...(urlObj.protocol === 'https:' && net.isIP(rawHostname) === 0
          ? { servername: rawHostname }
          : {}),
      };

      const req = transport.request(requestOptions, (res) => {
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        cleanupListeners();

        const status = res.statusCode ?? 200;
        const statusText = res.statusMessage ?? '';
        const responseHeaders = toWebHeaders(res.headers);
        const nullBody = status === 204 || status === 205 || status === 304 || method === 'HEAD';

        if (nullBody) {
          res.resume();
          resolve(new Response(null, { status, statusText, headers: responseHeaders }));
          return;
        }

        const encodingHeader =
          typeof res.headers['content-encoding'] === 'string'
            ? res.headers['content-encoding']
            : undefined;
        const webStream = createDecodedWebStream(res, encodingHeader, signal, options.maxBytes);
        resolve(new Response(webStream, { status, statusText, headers: responseHeaders }));
      });

      req.on('error', (err) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(err);
      });

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (requestBody && requestBody.byteLength > 0) {
        req.write(requestBody);
      }
      req.end();
    });
  };
}

/**
 * Combines `safeFetchWithGuards` URL/redirect/timeout validation with Node.js
 * DNS resolution checks and connect-time IP pinning (unless a custom mock `fetchFn` is supplied).
 */
export async function safeNodeFetchWithGuards(
  rawUrl: string,
  options: SafeNodeFetchOptions = {}
): Promise<SafeFetchResult> {
  const { lookupFn, fetchFn, beforeFetch, maxBytes, ...rest } = options;
  const effectiveFetch =
    fetchFn ??
    createPinnedFetch({
      allowPrivate: options.allowPrivate,
      lookupFn,
      maxBytes,
    });

  const combinedBeforeFetch: SafeFetchOptions['beforeFetch'] =
    fetchFn && lookupFn
      ? async (parsedUrl) => {
          await resolveAndValidateHostnameIps(parsedUrl.hostname, {
            allowPrivate: options.allowPrivate,
            lookupFn,
          });
          if (beforeFetch) {
            await beforeFetch(parsedUrl);
          }
        }
      : beforeFetch;

  return safeFetchWithGuards(rawUrl, {
    ...rest,
    fetchFn: effectiveFetch,
    beforeFetch: combinedBeforeFetch,
  });
}
