/**
 * Shared SSRF Guards, Safe Fetcher & Template Escaping Utilities (security.ts)
 *
 * Pure Web-Standard TypeScript (zero Node built-ins) so it runs identically in
 * Cloudflare Workers, Edge runtimes, MCP server, CLI, Studio, and Chrome Extension.
 */

export function stripXmlControlChars(input: string): string {
  // Remove XML 1.0 illegal control characters while preserving tab/LF/CR
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

export function escapeHtmlText(input: string): string {
  return stripXmlControlChars(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeScriptJson(jsonStr: string): string {
  return jsonStr
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function escapePhpSingleQuoted(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Escapes HTML text for safe inclusion inside Shopify Liquid markup (including `{% raw %}...{% endraw %}`),
 * replacing `{`, `}`, and `%` with HTML character references so Liquid delimiters cannot break out or evaluate.
 */
export function escapeLiquidHtmlText(input: string): string {
  return escapeHtmlText(input)
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;')
    .replace(/%/g, '&#37;');
}

/**
 * Escapes JSON string literals for safe embedding inside Shopify Liquid templates (`{% raw %}...{% endraw %}`),
 * converting `{`, `}`, and `%` inside JSON string values into standard JSON Unicode escapes (`\u007b`, `\u007d`,
 * `\u0025`) so `{{`, `{%`, and `{% endraw %}` SSTI payloads cannot evaluate while preserving exact `JSON.parse()` output.
 */
export function escapeLiquidScriptJson(jsonStr: string): string {
  return escapeScriptJson(jsonStr).replace(/"(?:\\.|[^"\\])*"/g, (token) =>
    token
      .replace(/\{/g, '\\u007b')
      .replace(/\}/g, '\\u007d')
      .replace(/%/g, '\\u0025')
  );
}

const VALID_HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function isValidHexColor(color: string): boolean {
  return VALID_HEX_COLOR_REGEX.test(color.trim());
}

function isPrivateOrReservedIpv4Octets(octets: number[]): boolean {
  if (octets.length !== 4) return true;
  const [a = 0, b = 0, c = 0] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // "this", RFC1918, loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Alibaba metadata 100.100.100.200
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv4Part(part: string): number | null {
  if (!part) return null;
  let value: number;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    value = parseInt(part, 16);
  } else if (/^0[0-7]*$/.test(part)) {
    value = parseInt(part, 8);
  } else if (/^[1-9]\d*$/.test(part)) {
    value = parseInt(part, 10);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    return null;
  }
  return value;
}

function parseDottedOrNumericIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;

  const nums: number[] = [];
  for (const part of parts) {
    const parsed = parseIpv4Part(part);
    if (parsed === null) return null;
    nums.push(parsed);
  }

  if (nums.length === 4) {
    return nums.every((n) => n <= 0xff) ? nums : null;
  }
  if (nums.length === 3) {
    const [a = 0, b = 0, c = 0] = nums;
    if (a <= 0xff && b <= 0xff && c <= 0xffff) {
      return [a, b, (c >>> 8) & 0xff, c & 0xff];
    }
    return null;
  }
  if (nums.length === 2) {
    const [a = 0, b = 0] = nums;
    if (a <= 0xff && b <= 0xffffff) {
      return [a, (b >>> 16) & 0xff, (b >>> 8) & 0xff, b & 0xff];
    }
    return null;
  }

  const single = nums[0]!;
  return [
    (single >>> 24) & 0xff,
    (single >>> 16) & 0xff,
    (single >>> 8) & 0xff,
    single & 0xff,
  ];
}

function embeddedIpv4WordsToOctets(hi: number, lo: number): number[] {
  return [(hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff];
}

function expandIpv6Words(rawHost: string): number[] | null {
  if (rawHost.includes('%')) return null;
  let host = rawHost;
  if (!host.includes(':')) return null;

  // Handle embedded IPv4 tail like ::ffff:127.0.0.1, ::127.0.0.1, ::ffff:0:127.0.0.1, or 64:ff9b::10.0.0.1
  const lastColon = host.lastIndexOf(':');
  const tail = host.slice(lastColon + 1);
  if (tail.includes('.')) {
    const prefix = host.slice(0, lastColon + 1);
    if (prefix.includes('.')) return null;
    const octets = parseDottedOrNumericIpv4(tail);
    if (!octets) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    host = `${prefix}${hi}:${lo}`;
  }

  const sides = host.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;

  const words: number[] = [];
  for (const w of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(w)) return null;
    words.push(parseInt(w, 16));
  }
  return words;
}

function isPrivateOrReservedIpv6Words(words: number[]): boolean {
  if (words.length !== 8) return true;
  const w0 = words[0] ?? 0;
  const w1 = words[1] ?? 0;
  const w2 = words[2] ?? 0;
  const w3 = words[3] ?? 0;
  const w4 = words[4] ?? 0;
  const w5 = words[5] ?? 0;
  const w6 = words[6] ?? 0;
  const w7 = words[7] ?? 0;

  // ::/96 deprecated IPv4-compatible IPv6 (also covers ::/128 unspecified & ::1/128 loopback)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6 -> validate embedded IPv4
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return isPrivateOrReservedIpv4Octets(embeddedIpv4WordsToOctets(w6, w7));
  }
  // ::ffff:0:0:0/96 IPv4-translated IPv6 -> validate embedded IPv4
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    return isPrivateOrReservedIpv4Octets(embeddedIpv4WordsToOctets(w6, w7));
  }
  // 100::/64 Discard-Only Address Block (RFC 6666)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  // 2001::/32 Teredo tunneling
  if (w0 === 0x2001 && w1 === 0x0000) return true;
  // 2001:2::/48 Benchmarking (RFC 5180)
  if (w0 === 0x2001 && w1 === 0x0002 && w2 === 0) return true;
  // 2001:db8::/32 Documentation (RFC 3849)
  if (w0 === 0x2001 && w1 === 0x0db8) return true;
  // 2002::/16 6to4 transition -> validate embedded IPv4 in words[1..2]
  if (w0 === 0x2002) {
    return isPrivateOrReservedIpv4Octets(embeddedIpv4WordsToOctets(w1, w2));
  }
  // 64:ff9b::/96 NAT64 well-known prefix -> validate embedded IPv4
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return isPrivateOrReservedIpv4Octets(embeddedIpv4WordsToOctets(w6, w7));
  }
  // 64:ff9b:1::/48 NAT64 local-use prefix (RFC 8215)
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) return true;
  // fc00::/7 Unique local address (ULA)
  if ((w0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-local (covers fe80 through febf)
  if ((w0 & 0xffc0) === 0xfe80) return true;
  // fec0::/10 Deprecated site-local unicast
  if ((w0 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 Multicast
  if ((w0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Hardened SSRF host guard rejecting loopback, link-local, RFC1918, CGNAT,
 * trailing-dot localhost, obfuscated IPv4 shorthands, IPv6 zone IDs, and
 * transition/embedded-IPv4 IPv6 addresses.
 */
export function isSafePublicHostname(hostname: string): boolean {
  const trimmed = hostname.toLowerCase().trim();
  if (!trimmed || trimmed.includes('%')) return false;

  const cleaned = trimmed.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!cleaned || cleaned.includes('%')) return false;

  if (
    cleaned === 'localhost' ||
    cleaned.endsWith('.localhost') ||
    cleaned.endsWith('.local') ||
    cleaned.endsWith('.internal') ||
    cleaned.endsWith('.localdomain')
  ) {
    return false;
  }

  const ipv4Octets = parseDottedOrNumericIpv4(cleaned);
  if (ipv4Octets) {
    return !isPrivateOrReservedIpv4Octets(ipv4Octets);
  }

  const ipv6Words = expandIpv6Words(cleaned);
  if (ipv6Words) {
    return !isPrivateOrReservedIpv6Words(ipv6Words);
  }

  return cleaned.includes('.');
}

export interface ValidatePublicUrlOptions {
  allowPrivate?: boolean;
  allowedPorts?: number[];
  allowAnyPort?: boolean;
}

/**
 * Normalizes and validates an untrusted URL against scheme, credentials, port, and SSRF rules.
 */
export function validatePublicHttpUrl(
  rawInput: string,
  options: ValidatePublicUrlOptions = {}
): URL {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty.');
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
    ? trimmed
    : trimmed.startsWith('//')
      ? `https:${trimmed}`
      : `https://${trimmed}`;

  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not permitted.');
  }

  const allowedPorts = options.allowedPorts ?? [80, 443];
  if (parsed.port && !options.allowAnyPort) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || !allowedPorts.includes(portNum)) {
      throw new Error(`Port "${parsed.port}" is not permitted for public fetching.`);
    }
  }

  if (!options.allowPrivate && !isSafePublicHostname(parsed.hostname)) {
    throw new Error('Private, localhost, or internal IP hostnames cannot be fetched.');
  }

  return parsed;
}

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // ignore stream cancellation failure
  }
}

/**
 * Reads a fetch Response up to `maxBytes` raw bytes safely (preventing unbounded memory OOM).
 */
export async function readResponseBytesWithLimit(
  res: Response,
  maxBytes = 2 * 1024 * 1024
): Promise<Uint8Array> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await cancelResponseBody(res);
      throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const bytes =
      typeof res.arrayBuffer === 'function'
        ? new Uint8Array(await res.arrayBuffer())
        : new TextEncoder().encode(await res.text());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    return bytes;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    await reader.cancel(err).catch(() => {});
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release failure
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Reads a fetch Response up to `maxBytes` UTF-8 bytes safely (preventing unbounded memory OOM).
 */
export async function readResponseTextWithLimit(
  res: Response,
  maxBytes = 2 * 1024 * 1024
): Promise<string> {
  const bytes = await readResponseBytesWithLimit(res, maxBytes);
  return new TextDecoder().decode(bytes);
}

export interface SafeFetchOptions {
  fetchFn?: typeof fetch;
  /** Optional async pre-connect host validator (e.g., DNS resolution check in Node.js) called before every hop. */
  beforeFetch?: (parsedUrl: URL) => Promise<void> | void;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  allowPrivate?: boolean;
  allowedPorts?: number[];
  allowAnyPort?: boolean;
  /** When true, rejects non-2xx responses after explicitly cancelling their unread body stream. */
  rejectNonOk?: boolean;
  signal?: AbortSignal;
}

export interface SafeFetchResult {
  response: Response;
  finalUrl: string;
}

function createFetchAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  return new DOMException('The operation was aborted.', 'AbortError');
}

function wrapResponseWithTimeout(
  response: Response,
  controller: AbortController,
  cleanup: () => void
): Response {
  if (
    !response.body ||
    typeof response.body.getReader !== 'function' ||
    response.status < 200 ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304
  ) {
    cleanup();
    return response;
  }

  const sourceReader = response.body.getReader();
  let settled = false;
  let onAbort: (() => void) | null = null;

  const cleanupHooks = () => {
    if (onAbort) {
      controller.signal.removeEventListener('abort', onAbort);
      onAbort = null;
    }
    cleanup();
  };

  const wrappedBody = new ReadableStream<Uint8Array>({
    start(streamCtrl) {
      onAbort = () => {
        const abortErr = createFetchAbortError(controller.signal);
        if (!settled) {
          settled = true;
          cleanupHooks();
          try {
            streamCtrl.error(abortErr);
          } catch {
            // ignore closed stream
          }
        }
        sourceReader
          .cancel(abortErr)
          .catch(() => {})
          .finally(() => {
            try {
              sourceReader.releaseLock();
            } catch {
              // ignore release failure
            }
          });
      };

      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      controller.signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(streamCtrl) {
      try {
        while (!settled) {
          const { done, value } = await sourceReader.read();
          if (settled) return;
          if (done) {
            settled = true;
            cleanupHooks();
            try {
              sourceReader.releaseLock();
            } catch {
              // ignore release failure
            }
            streamCtrl.close();
            return;
          }
          if (value && value.byteLength > 0) {
            streamCtrl.enqueue(value);
            return;
          }
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanupHooks();
          try {
            sourceReader.releaseLock();
          } catch {
            // ignore release failure
          }
          streamCtrl.error(err);
        }
      }
    },
    async cancel(reason) {
      if (settled) return;
      settled = true;
      cleanupHooks();
      try {
        await sourceReader.cancel(reason);
      } catch {
        // ignore cancel failure
      } finally {
        try {
          sourceReader.releaseLock();
        } catch {
          // ignore release failure
        }
      }
    },
  });

  const wrapped = new Response(wrappedBody, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  if (response.url) {
    try {
      Object.defineProperty(wrapped, 'url', { value: response.url, configurable: true });
    } catch {
      // ignore non-configurable url environments
    }
  }
  return wrapped;
}

/**
 * Fetches an external HTTP/HTTPS URL using `redirect: 'manual'`, re-validating every redirect hop
 * against SSRF rules so open redirects cannot bounce to internal or metadata hosts, and keeping the
 * timeout active end-to-end across response body reads.
 */
export async function safeFetchWithGuards(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 10000;

  let currentParsed = validatePublicHttpUrl(rawUrl, {
    allowPrivate: options.allowPrivate,
    allowedPorts: options.allowedPorts,
    allowAnyPort: options.allowAnyPort,
  });
  let currentUrl = currentParsed.toString();

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms.`, 'AbortError'));
  }, timeoutMs);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const maybeUnref = (timer as { unref?: () => void }).unref;
    if (typeof maybeUnref === 'function') {
      maybeUnref.call(timer);
    }
  }

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    options.signal?.removeEventListener('abort', onParentAbort);
  };

  let handedOffToResponse = false;
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (options.beforeFetch) {
        await options.beforeFetch(currentParsed);
      }

      const response = await fetchFn(currentUrl, {
        headers: options.headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      const isRedirect = response.status >= 300 && response.status < 400;
      const location = response.headers.get('location');
      if (isRedirect && location) {
        await cancelResponseBody(response);
        if (hop >= maxRedirects) {
          throw new Error(`Exceeded maximum redirect hops (${maxRedirects}).`);
        }
        const nextUrlObj = new URL(location, currentUrl);
        currentParsed = validatePublicHttpUrl(nextUrlObj.toString(), {
          allowPrivate: options.allowPrivate,
          allowedPorts: options.allowedPorts,
          allowAnyPort: options.allowAnyPort,
        });
        currentUrl = currentParsed.toString();
        continue;
      }

      if (options.rejectNonOk && !response.ok) {
        await cancelResponseBody(response);
        throw new Error(`Upstream returned HTTP ${response.status} ${response.statusText}`.trim());
      }

      handedOffToResponse = true;
      return {
        response: wrapResponseWithTimeout(response, controller, cleanup),
        finalUrl: currentUrl,
      };
    }
    throw new Error('Redirect resolution loop terminated unexpectedly.');
  } finally {
    if (!handedOffToResponse) {
      cleanup();
    }
  }
}
