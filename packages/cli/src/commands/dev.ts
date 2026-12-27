import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable, type Transform } from 'node:stream';
import zlib from 'node:zlib';
import pc from 'picocolors';
import {
  auditAndScore,
  readResponseTextWithLimit,
  validatePublicHttpUrl,
} from '@agentlens/core';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';
import { getAsciiBanner } from '../banner.js';
import { renderHydratedDom } from '../render.js';

export interface DevProxyOptions {
  proxy: string;
  port?: string | number;
  watch?: boolean;
  path?: string;
  render?: boolean;
  debounceMs?: number;
  timeoutMs?: number;
  maxHtmlBytes?: number;
  quiet?: boolean;
  fetchFn?: typeof fetch;
  onAudit?: (snapshot: DevAuditSnapshot) => void;
}

export interface DevAuditSnapshot {
  url: string;
  pathname: string;
  auditedAt: string;
  trigger: 'proxy' | 'watch' | 'manual';
  sFetch: number;
  sRender: number;
  blindnessGap: number;
  status: AgentLensReport['status'];
  deductionCount: number;
  ghostCount: number;
  changedFile?: string;
  topDeductions: Array<{
    ruleId: string;
    severity: string;
    lostPoints: number;
    title: string;
  }>;
}

export interface DevProxyState {
  status: 'ok';
  proxyUrl: string;
  upstreamUrl: string;
  watchEnabled: boolean;
  watchDir: string;
  auditCount: number;
  lastAuditedPath: string;
  lastAudit: DevAuditSnapshot | null;
}

export interface DevProxyHandle {
  server: http.Server;
  port: number;
  proxyId: string;
  proxyUrl: string;
  upstreamUrl: string;
  getState: () => DevProxyState;
  triggerAudit: (pathname?: string, trigger?: 'proxy' | 'watch' | 'manual', changedFile?: string) => Promise<DevAuditSnapshot | null>;
  close: () => Promise<void>;
}

const DEFAULT_UPSTREAM_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_PROXY_HOPS = 2;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const LOCAL_PROXY_HOST_ALIASES = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const IGNORED_WATCH_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'coverage',
]);

const WATCHED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.json',
  '.astro',
  '.vue',
  '.svelte',
  '.md',
  '.mdx',
  '.txt',
]);

function parsePortOption(rawPort?: string | number): number {
  if (rawPort === undefined) return 4000;
  const parsed = typeof rawPort === 'number' ? rawPort : Number(rawPort.trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port "${String(rawPort)}". Expected an integer between 0 and 65535.`);
  }
  return parsed;
}

function validateUpstreamUrl(rawProxy: string): URL {
  try {
    return validatePublicHttpUrl(rawProxy, {
      allowPrivate: true,
      allowAnyPort: true,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Invalid --proxy URL "${rawProxy}" (${detail}). Expected http://localhost:3000 or another valid HTTP(S) URL.`
    );
  }
}

function getEffectivePort(urlObj: URL): number {
  if (urlObj.port) {
    return Number(urlObj.port);
  }
  return urlObj.protocol === 'https:' ? 443 : 80;
}

function isSelfProxyUpstream(upstreamBase: URL, proxyPort: number): boolean {
  if (upstreamBase.protocol !== 'http:') {
    return false;
  }
  const cleanHost = upstreamBase.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (!LOCAL_PROXY_HOST_ALIASES.has(cleanHost)) {
    return false;
  }
  return getEffectivePort(upstreamBase) === proxyPort;
}

/**
 * Strictly validates that an incoming HTTP request-target is in safe origin-form
 * (`/path?query`) and resolves exclusively within `upstreamBase.origin`, blocking
 * open-proxy / SSRF bypasses (`http://...`, `//evil.example`, `/\evil.example`, control chars).
 */
export function resolveSafeProxyTarget(rawRequestTarget: string, upstreamBase: URL): URL | null {
  if (!rawRequestTarget || typeof rawRequestTarget !== 'string') {
    return null;
  }
  if (/[\x00-\x20\x7F]/.test(rawRequestTarget)) {
    return null;
  }
  if (
    !rawRequestTarget.startsWith('/') ||
    rawRequestTarget.startsWith('//') ||
    rawRequestTarget.startsWith('/\\')
  ) {
    return null;
  }
  try {
    const resolved = new URL(rawRequestTarget, upstreamBase);
    if (resolved.origin !== upstreamBase.origin) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

function resolveProxyOrigin(incomingHostHeader: string | string[] | undefined, activePort: number): string {
  const rawHost = Array.isArray(incomingHostHeader) ? incomingHostHeader[0] : incomingHostHeader;
  if (rawHost && !/[\x00-\x20\x7F/\\@]/.test(rawHost)) {
    try {
      const candidate = new URL(`http://${rawHost}`);
      const cleanHost = candidate.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
      if (LOCAL_PROXY_HOST_ALIASES.has(cleanHost) && getEffectivePort(candidate) === activePort) {
        return candidate.origin;
      }
    } catch {
      // Ignore malformed Host header and fall back to loopback binding origin
    }
  }
  return `http://127.0.0.1:${activePort}`;
}

export function rewriteRedirectLocation(
  rawLocation: string,
  upstreamBase: URL,
  upstreamTarget: URL,
  proxyOrigin: string
): string {
  try {
    const resolved = new URL(rawLocation, upstreamTarget);
    if (resolved.origin === upstreamBase.origin) {
      const targetProxyBase = new URL(proxyOrigin);
      resolved.protocol = targetProxyBase.protocol;
      resolved.host = targetProxyBase.host;
      return resolved.toString();
    }
    return rawLocation;
  } catch {
    return rawLocation;
  }
}

function isHtmlContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return lower.includes('text/html') || lower.includes('application/xhtml+xml');
}

function getHeaderFirstValue(val: string | string[] | undefined): string | undefined {
  if (val === undefined) return undefined;
  return Array.isArray(val) ? val[0] : val;
}

function getHeaderCommaTokens(val: string | string[] | undefined): string[] {
  if (val === undefined) return [];
  const joined = Array.isArray(val) ? val.join(',') : val;
  return joined
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

interface HeaderSanitizeOptions {
  stripContentEncoding?: boolean;
  stripContentLength?: boolean;
  upstreamBase: URL;
  upstreamTarget: URL;
  proxyOrigin: string;
  statusCode: number;
}

function shouldSkipResponseHeader(lowerKey: string, options: HeaderSanitizeOptions): boolean {
  if (HOP_BY_HOP_RESPONSE_HEADERS.has(lowerKey)) return true;
  if (options.stripContentEncoding && lowerKey === 'content-encoding') return true;
  if (options.stripContentLength && lowerKey === 'content-length') return true;
  return false;
}

function sanitizeNodeResponseHeaders(
  rawHeaders: http.IncomingHttpHeaders,
  options: HeaderSanitizeOptions
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (shouldSkipResponseHeader(lower, options)) continue;

    if (lower === 'set-cookie') {
      out['set-cookie'] = Array.isArray(value) ? [...value] : [value];
      continue;
    }
    if (lower === 'location' && REDIRECT_STATUS_CODES.has(options.statusCode)) {
      const rawLoc = Array.isArray(value) ? value[0] : value;
      if (typeof rawLoc === 'string') {
        out['location'] =
          rawLoc.length > 0
            ? rewriteRedirectLocation(
                rawLoc,
                options.upstreamBase,
                options.upstreamTarget,
                options.proxyOrigin
              )
            : rawLoc;
      }
      continue;
    }
    out[lower] = value;
  }
  return out;
}

function sanitizeFetchResponseHeaders(
  headers: Headers,
  options: HeaderSanitizeOptions
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  const setCookies =
    typeof (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : [];
  if (setCookies.length > 0) {
    out['set-cookie'] = setCookies;
  }

  for (const [key, value] of headers.entries()) {
    const lower = key.toLowerCase();
    if (shouldSkipResponseHeader(lower, options)) continue;
    if (lower === 'set-cookie') {
      if (setCookies.length === 0) {
        out['set-cookie'] = [value];
      }
      continue;
    }
    if (lower === 'location' && REDIRECT_STATUS_CODES.has(options.statusCode)) {
      out['location'] = rewriteRedirectLocation(
        value,
        options.upstreamBase,
        options.upstreamTarget,
        options.proxyOrigin
      );
      continue;
    }
    out[lower] = value;
  }
  return out;
}

async function readAndDecodeNodeHtmlBody(
  upstreamRes: http.IncomingMessage,
  contentEncodingHeader: string | undefined,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  const normalizedEncoding = (contentEncodingHeader ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  let decompressor: Transform | null = null;
  if (normalizedEncoding === 'gzip' || normalizedEncoding === 'x-gzip') {
    decompressor = zlib.createGunzip({ maxOutputLength: maxBytes });
  } else if (normalizedEncoding === 'deflate') {
    decompressor = zlib.createInflate({ maxOutputLength: maxBytes });
  } else if (normalizedEncoding === 'br') {
    decompressor = zlib.createBrotliDecompress({ maxOutputLength: maxBytes });
  }

  const outputStream: Readable = decompressor ? upstreamRes.pipe(decompressor) : upstreamRes;

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      upstreamRes.destroy(err);
      if (decompressor && !decompressor.destroyed) {
        decompressor.destroy(err);
      }
      reject(err);
    };

    const onAbort = () => {
      const err =
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('Upstream HTML response timed out.', 'AbortError');
      fail(err);
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    if (decompressor) {
      upstreamRes.on('error', (err) => fail(err));
    }

    outputStream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new Error(`Upstream HTML response exceeds maximum allowed size (${maxBytes} bytes).`));
        return;
      }
      chunks.push(buf);
    });

    outputStream.on('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, total));
    });

    outputStream.on('error', (err) => fail(err));
  });
}

function sendJsonError(
  res: http.ServerResponse,
  statusCode: number,
  payload: Record<string, unknown>
): void {
  if (res.headersSent || res.writableEnded) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function loadLocalNcsConfig(watchDir: string): FactsConfig['ncs'] | undefined {
  const candidates = [
    path.join(watchDir, 'facts.config.json'),
    path.join(process.cwd(), 'facts.config.json'),
  ];
  for (const configPath of new Set(candidates)) {
    if (!fs.existsSync(configPath) || !fs.statSync(configPath).isFile()) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<FactsConfig>;
      if (parsed.ncs) return parsed.ncs;
    } catch {
      // Skip malformed JSON mid-edit while user saves facts.config.json
    }
  }
  return undefined;
}

function shouldHandleWatchChange(filename: string | Buffer | null): string | null {
  if (!filename) return 'workspace-file';
  const rel = typeof filename === 'string' ? filename : filename.toString('utf8');
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  if (segments.some((seg) => IGNORED_WATCH_SEGMENTS.has(seg))) {
    return null;
  }
  const ext = path.extname(rel).toLowerCase();
  if (ext && !WATCHED_EXTENSIONS.has(ext)) {
    return null;
  }
  return rel;
}

function createSnapshot(
  url: string,
  pathname: string,
  report: AgentLensReport,
  trigger: DevAuditSnapshot['trigger'],
  changedFile?: string
): DevAuditSnapshot {
  return {
    url,
    pathname,
    auditedAt: report.auditedAt,
    trigger,
    sFetch: report.sFetch,
    sRender: report.sRender,
    blindnessGap: report.blindnessGap,
    status: report.status,
    deductionCount: report.deductions.length,
    ghostCount: report.ghostElements.length,
    ...(changedFile ? { changedFile } : {}),
    topDeductions: report.deductions.slice(0, 5).map((d) => ({
      ruleId: d.ruleId,
      severity: d.severity,
      lostPoints: d.lostPoints,
      title: d.title,
    })),
  };
}

function formatScoreColor(score: number): string {
  if (score >= 85) return pc.green(`${score}/100`);
  if (score >= 60) return pc.yellow(`${score}/100`);
  return pc.red(`${score}/100`);
}

function logSnapshot(snapshot: DevAuditSnapshot, quiet?: boolean): void {
  if (quiet) return;
  const tag =
    snapshot.trigger === 'watch'
      ? pc.magenta(`[watch${snapshot.changedFile ? `: ${snapshot.changedFile}` : ''}]`)
      : snapshot.trigger === 'manual'
        ? pc.blue('[manual]')
        : pc.cyan('[proxy]');

  const gapText =
    snapshot.blindnessGap > 15
      ? pc.red(`ΔS=${snapshot.blindnessGap}`)
      : pc.green(`ΔS=${snapshot.blindnessGap}`);

  console.log(
    `  ${tag} ${pc.bold(snapshot.pathname)}  S_fetch=${formatScoreColor(snapshot.sFetch)}  S_render=${formatScoreColor(snapshot.sRender)}  ${gapText}  deductions=${snapshot.deductionCount}`
  );
  for (const d of snapshot.topDeductions.slice(0, 2)) {
    console.log(pc.gray(`    ↳ [${d.severity}] ${d.ruleId}: ${d.title} (-${d.lostPoints} pts)`));
  }
}

async function readIncomingBody(req: http.IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

export async function startDevProxyServer(options: DevProxyOptions): Promise<DevProxyHandle> {
  const upstreamBase = validateUpstreamUrl(options.proxy);
  const requestedPort = parsePortOption(options.port);
  const watchDir = path.resolve(process.cwd(), options.path ?? '.');
  const watchEnabled = options.watch !== false;
  const debounceMs = Math.max(50, options.debounceMs ?? 250);
  const upstreamTimeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS);
  const maxHtmlBytes = Math.max(1024, options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES);
  const proxyInstanceId = crypto.randomUUID();

  let auditCount = 0;
  let lastAuditedPath = '/';
  let lastAudit: DevAuditSnapshot | null = null;
  let cachedRobots: { text: string | null; fetchedAt: number } = { text: null, fetchedAt: 0 };
  let activePort = requestedPort;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let watcher: fs.FSWatcher | undefined;
  let closed = false;

  async function fetchRobotsCached(force = false): Promise<string | null> {
    const now = Date.now();
    if (!force && now - cachedRobots.fetchedAt < 5000) {
      return cachedRobots.text;
    }
    try {
      const robotsUrl = new URL('/robots.txt', upstreamBase).toString();
      const res = await (options.fetchFn ?? fetch)(robotsUrl, {
        headers: {
          'User-Agent': 'AgentLens-DevProxy/1.0',
          'x-agentlens-proxy-id': proxyInstanceId,
          'x-agentlens-proxy-hops': '1',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(3000, upstreamTimeoutMs)),
      });
      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        cachedRobots = { text: null, fetchedAt: now };
        return null;
      }
      const text = await readResponseTextWithLimit(res, 512 * 1024);
      cachedRobots = { text, fetchedAt: now };
      return text;
    } catch {
      cachedRobots = { text: null, fetchedAt: now };
      return null;
    }
  }

  async function evaluateHtmlAndRecord(
    targetUrl: string,
    pathname: string,
    rawHtml: string,
    trigger: DevAuditSnapshot['trigger'],
    changedFile?: string
  ): Promise<DevAuditSnapshot> {
    let hydratedHtml = rawHtml;
    if (options.render) {
      const renderResult = await renderHydratedDom(targetUrl);
      if (renderResult.success && renderResult.html) {
        hydratedHtml = renderResult.html;
      }
    }

    const robotsTxt = await fetchRobotsCached(trigger === 'watch' && changedFile?.endsWith('robots.txt'));
    const ncsConfig = loadLocalNcsConfig(watchDir);
    const report = auditAndScore({
      targetUrl,
      rawHtml,
      hydratedHtml,
      robotsTxt,
      ncsConfig,
    });

    const snapshot = createSnapshot(targetUrl, pathname, report, trigger, changedFile);
    auditCount += 1;
    lastAuditedPath = pathname;
    lastAudit = snapshot;
    logSnapshot(snapshot, options.quiet);
    options.onAudit?.(snapshot);
    return snapshot;
  }

  async function triggerAudit(
    pathname = lastAuditedPath,
    trigger: DevAuditSnapshot['trigger'] = 'manual',
    changedFile?: string
  ): Promise<DevAuditSnapshot | null> {
    if (closed) return null;
    const candidatePath = pathname.startsWith('/') ? pathname : `/${pathname}`;
    const targetObj = resolveSafeProxyTarget(candidatePath, upstreamBase);
    if (!targetObj) {
      return null;
    }
    const targetUrl = targetObj.toString();
    try {
      const res = await (options.fetchFn ?? fetch)(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)',
          'Cache-Control': 'no-cache',
          'x-agentlens-proxy-id': proxyInstanceId,
          'x-agentlens-proxy-hops': '1',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(5000, upstreamTimeoutMs)),
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !isHtmlContentType(contentType)) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        return null;
      }
      const html = await readResponseTextWithLimit(res, maxHtmlBytes);
      return await evaluateHtmlAndRecord(
        targetUrl,
        `${targetObj.pathname}${targetObj.search}`,
        html,
        trigger,
        changedFile
      );
    } catch {
      return null;
    }
  }

  function getState(): DevProxyState {
    return {
      status: 'ok',
      proxyUrl: `http://127.0.0.1:${activePort}`,
      upstreamUrl: upstreamBase.toString().replace(/\/$/, ''),
      watchEnabled,
      watchDir,
      auditCount,
      lastAuditedPath,
      lastAudit,
    };
  }

  function attachAuditHeaders(outHeaders: http.OutgoingHttpHeaders, snapshot: DevAuditSnapshot): void {
    outHeaders['x-agentlens-s-fetch'] = String(snapshot.sFetch);
    outHeaders['x-agentlens-s-render'] = String(snapshot.sRender);
    outHeaders['x-agentlens-blindness-gap'] = String(snapshot.blindnessGap);
    outHeaders['x-agentlens-status'] = snapshot.status;
    outHeaders['x-agentlens-deductions'] = String(snapshot.deductionCount);
  }

  async function forwardWithCustomFetch(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    upstreamTarget: URL,
    proxyOrigin: string,
    forwardHeaders: Record<string, string>,
    customFetch: typeof fetch
  ): Promise<void> {
    const reqMethod = (req.method ?? 'GET').toUpperCase();
    const controller = new AbortController();
    let timedOut = false;
    let timerCleared = false;

    const clearTimeoutTimer = () => {
      if (timerCleared) return;
      timerCleared = true;
      clearTimeout(timeoutTimer);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException(`Upstream timed out after ${upstreamTimeoutMs}ms.`, 'AbortError'));
    }, upstreamTimeoutMs);

    const onClientAbort = () => {
      if (!res.writableFinished) {
        clearTimeoutTimer();
        controller.abort(new DOMException('Client disconnected.', 'AbortError'));
      }
    };
    res.on('close', onClientAbort);
    req.on('aborted', onClientAbort);

    try {
      const reqBody = await readIncomingBody(req);
      const upstreamRes = await customFetch(upstreamTarget.toString(), {
        method: reqMethod,
        headers: forwardHeaders,
        body: reqBody ? new Uint8Array(reqBody) : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });

      const contentType = upstreamRes.headers.get('content-type') ?? '';
      const isHtml = isHtmlContentType(contentType);
      const isNullBodyStatus =
        upstreamRes.status === 204 || upstreamRes.status === 205 || upstreamRes.status === 304;
      const declaredLen = Number(upstreamRes.headers.get('content-length') ?? '');
      const shouldBufferHtml =
        reqMethod === 'GET' &&
        isHtml &&
        !isNullBodyStatus &&
        !REDIRECT_STATUS_CODES.has(upstreamRes.status) &&
        (!Number.isFinite(declaredLen) || declaredLen <= maxHtmlBytes);

      if (shouldBufferHtml) {
        const html = await readResponseTextWithLimit(upstreamRes, maxHtmlBytes);
        clearTimeoutTimer();
        const payload = Buffer.from(html, 'utf8');
        const outHeaders = sanitizeFetchResponseHeaders(upstreamRes.headers, {
          stripContentEncoding: true,
          stripContentLength: true,
          upstreamBase,
          upstreamTarget,
          proxyOrigin,
          statusCode: upstreamRes.status,
        });
        const snapshot = await evaluateHtmlAndRecord(
          upstreamTarget.toString(),
          `${upstreamTarget.pathname}${upstreamTarget.search}`,
          html,
          'proxy'
        );
        attachAuditHeaders(outHeaders, snapshot);
        outHeaders['content-length'] = String(payload.byteLength);
        if (!res.writableEnded) {
          res.writeHead(upstreamRes.status, outHeaders);
          res.end(payload);
        }
        return;
      }

      // Non-HTML / SSE / HEAD: stop initial timeout as soon as response headers arrive and stream through
      clearTimeoutTimer();
      const outHeaders = sanitizeFetchResponseHeaders(upstreamRes.headers, {
        stripContentEncoding: false,
        stripContentLength: false,
        upstreamBase,
        upstreamTarget,
        proxyOrigin,
        statusCode: upstreamRes.status,
      });

      res.writeHead(upstreamRes.status, outHeaders);
      res.flushHeaders?.();

      if (reqMethod === 'HEAD' || isNullBodyStatus || !upstreamRes.body) {
        try {
          await upstreamRes.body?.cancel();
        } catch {
          // ignore
        }
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>
      );
      await new Promise<void>((resolve, reject) => {
        const onAbortStream = () => {
          nodeStream.destroy();
          resolve();
        };
        res.once('close', onAbortStream);
        nodeStream.on('data', (chunk: Buffer) => {
          if (res.writableEnded) return;
          if (!res.write(chunk)) {
            nodeStream.pause();
          }
        });
        res.on('drain', () => nodeStream.resume());
        nodeStream.once('end', () => {
          res.off('close', onAbortStream);
          if (!res.writableEnded) res.end();
          resolve();
        });
        nodeStream.once('error', (err) => {
          res.off('close', onAbortStream);
          reject(err);
        });
      });
    } catch (err) {
      clearTimeoutTimer();
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJsonError(res, timedOut ? 504 : 502, {
        error: timedOut
          ? 'AgentLens dev proxy timed out waiting for upstream server'
          : 'AgentLens dev proxy could not reach upstream server',
        upstream: upstreamTarget.toString(),
        detail: message,
      });
    } finally {
      clearTimeoutTimer();
      res.off('close', onClientAbort);
      req.off('aborted', onClientAbort);
    }
  }

  function forwardWithNodeHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    upstreamTarget: URL,
    proxyOrigin: string,
    forwardHeaders: Record<string, string>
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const reqMethod = (req.method ?? 'GET').toUpperCase();
      const transport = upstreamTarget.protocol === 'https:' ? https : http;
      const port = getEffectivePort(upstreamTarget);
      const htmlController = new AbortController();

      let finished = false;
      let headersReceived = false;
      let timedOut = false;
      let activeUpstreamRes: http.IncomingMessage | null = null;
      let timeoutHandle: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timedOut = true;
        const timeoutErr = new Error(
          `Upstream request timed out after ${upstreamTimeoutMs}ms.`
        );
        htmlController.abort(timeoutErr);
        upstreamReq.destroy(timeoutErr);
        activeUpstreamRes?.destroy(timeoutErr);
        if (!res.headersSent) {
          sendJsonError(res, 504, {
            error: 'AgentLens dev proxy timed out waiting for upstream server',
            upstream: upstreamTarget.toString(),
            detail: timeoutErr.message,
          });
        } else if (!res.writableEnded) {
          res.destroy(timeoutErr);
        }
        finish();
      }, upstreamTimeoutMs);

      const clearActiveTimer = () => {
        if (timeoutHandle !== null) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
      };

      const onClientClose = () => {
        if (!res.writableFinished) {
          clearActiveTimer();
          htmlController.abort(new DOMException('Client disconnected.', 'AbortError'));
          upstreamReq.destroy();
          activeUpstreamRes?.destroy();
          finish();
        }
      };

      const onClientAborted = () => {
        clearActiveTimer();
        htmlController.abort(new DOMException('Client disconnected.', 'AbortError'));
        upstreamReq.destroy();
        activeUpstreamRes?.destroy();
        finish();
      };

      const finish = () => {
        if (finished) return;
        finished = true;
        clearActiveTimer();
        res.off('close', onClientClose);
        req.off('aborted', onClientAborted);
        resolve();
      };

      res.on('close', onClientClose);
      req.on('aborted', onClientAborted);

      const upstreamReq = transport.request(
        {
          protocol: upstreamTarget.protocol,
          hostname: upstreamTarget.hostname,
          port,
          path: `${upstreamTarget.pathname}${upstreamTarget.search}`,
          method: reqMethod,
          headers: forwardHeaders,
        },
        (upstreamRes) => {
          headersReceived = true;
          activeUpstreamRes = upstreamRes;
          if (finished || timedOut) {
            upstreamRes.destroy();
            return;
          }

          const statusCode = upstreamRes.statusCode ?? 502;
          const rawContentType = getHeaderFirstValue(upstreamRes.headers['content-type']) ?? '';
          const isHtml = isHtmlContentType(rawContentType);
          const isNullBodyStatus =
            statusCode === 204 || statusCode === 205 || statusCode === 304;
          const declaredLen = Number(getHeaderFirstValue(upstreamRes.headers['content-length']) ?? '');
          const shouldBufferHtml =
            reqMethod === 'GET' &&
            isHtml &&
            !isNullBodyStatus &&
            !REDIRECT_STATUS_CODES.has(statusCode) &&
            (!Number.isFinite(declaredLen) || declaredLen <= maxHtmlBytes);

          if (shouldBufferHtml) {
            const contentEncoding = getHeaderFirstValue(upstreamRes.headers['content-encoding']);
            void readAndDecodeNodeHtmlBody(
              upstreamRes,
              contentEncoding,
              maxHtmlBytes,
              htmlController.signal
            )
              .then(async (payload) => {
                if (finished || timedOut) return;
                clearActiveTimer();
                const outHeaders = sanitizeNodeResponseHeaders(upstreamRes.headers, {
                  stripContentEncoding: true,
                  stripContentLength: true,
                  upstreamBase,
                  upstreamTarget,
                  proxyOrigin,
                  statusCode,
                });
                const snapshot = await evaluateHtmlAndRecord(
                  upstreamTarget.toString(),
                  `${upstreamTarget.pathname}${upstreamTarget.search}`,
                  payload.toString('utf8'),
                  'proxy'
                );
                attachAuditHeaders(outHeaders, snapshot);
                outHeaders['content-length'] = String(payload.byteLength);
                if (!res.writableEnded && !res.headersSent) {
                  res.writeHead(statusCode, outHeaders);
                  res.end(payload);
                }
                finish();
              })
              .catch((err) => {
                if (finished) return;
                const detail = err instanceof Error ? err.message : String(err);
                if (!res.headersSent) {
                  sendJsonError(res, timedOut ? 504 : 502, {
                    error: timedOut
                      ? 'AgentLens dev proxy timed out reading upstream HTML'
                      : 'AgentLens dev proxy failed to read upstream HTML response',
                    upstream: upstreamTarget.toString(),
                    detail,
                  });
                } else if (!res.writableEnded) {
                  res.destroy();
                }
                finish();
              });
            return;
          }

          // Non-HTML (SSE, JSON, scripts, media) or HEAD / >10MB passthrough:
          // Clear header timeout immediately so long-lived SSE streams stay open cleanly.
          clearActiveTimer();

          const outHeaders = sanitizeNodeResponseHeaders(upstreamRes.headers, {
            stripContentEncoding: false,
            stripContentLength: false,
            upstreamBase,
            upstreamTarget,
            proxyOrigin,
            statusCode,
          });

          res.writeHead(statusCode, outHeaders);
          res.flushHeaders?.();

          if (reqMethod === 'HEAD' || isNullBodyStatus) {
            upstreamRes.resume();
            res.end();
            finish();
            return;
          }

          const onDrain = () => upstreamRes.resume();
          res.on('drain', onDrain);

          upstreamRes.on('data', (chunk: Buffer) => {
            if (finished || res.writableEnded) return;
            if (!res.write(chunk)) {
              upstreamRes.pause();
            }
          });

          upstreamRes.once('end', () => {
            res.off('drain', onDrain);
            if (!res.writableEnded) {
              res.end();
            }
            finish();
          });

          upstreamRes.once('error', () => {
            res.off('drain', onDrain);
            if (!res.writableEnded) {
              res.destroy();
            }
            finish();
          });
        }
      );

      upstreamReq.on('error', (err) => {
        if (finished || timedOut) return;
        clearActiveTimer();
        if (!headersReceived && !res.headersSent) {
          sendJsonError(res, 502, {
            error: 'AgentLens dev proxy could not reach upstream server',
            upstream: upstreamTarget.toString(),
            detail: err.message,
          });
        } else if (!res.writableEnded) {
          res.destroy(err);
        }
        finish();
      });

      if (reqMethod === 'GET' || reqMethod === 'HEAD') {
        upstreamReq.end();
      } else {
        req.on('error', () => upstreamReq.destroy());
        req.pipe(upstreamReq);
      }
    });
  }

  const server = http.createServer(async (req, res) => {
    const rawTarget = req.url ?? '/';
    const upstreamTarget = resolveSafeProxyTarget(rawTarget, upstreamBase);
    if (!upstreamTarget) {
      sendJsonError(res, 400, {
        error: 'Bad Request: invalid or off-origin request target',
      });
      return;
    }

    if (
      upstreamTarget.pathname === '/__agentlens/status' &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      const body = JSON.stringify(getState(), null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body)),
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
      return;
    }

    // Self-proxy / loop detection via per-instance ID and hop counter
    const incomingProxyIds = getHeaderCommaTokens(req.headers['x-agentlens-proxy-id']);
    const incomingHopsRaw = getHeaderFirstValue(req.headers['x-agentlens-proxy-hops']);
    const parsedHops = incomingHopsRaw !== undefined ? Number.parseInt(incomingHopsRaw, 10) : 0;
    const incomingHops = Number.isFinite(parsedHops) && parsedHops > 0 ? parsedHops : 0;

    if (incomingProxyIds.includes(proxyInstanceId) || incomingHops >= MAX_PROXY_HOPS) {
      sendJsonError(res, 508, {
        error: 'Loop Detected: recursive request to AgentLens dev proxy rejected',
      });
      return;
    }

    const forwardHeaders: Record<string, string> = {};
    for (const [key, val] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || val === undefined) continue;
      if (lower === 'x-agentlens-proxy-id' || lower === 'x-agentlens-proxy-hops') continue;
      forwardHeaders[key] = Array.isArray(val) ? val.join(', ') : val;
    }
    forwardHeaders['host'] = upstreamBase.host;
    forwardHeaders['x-agentlens-proxy-id'] = [...incomingProxyIds, proxyInstanceId].join(', ');
    forwardHeaders['x-agentlens-proxy-hops'] = String(incomingHops + 1);

    const proxyOrigin = resolveProxyOrigin(req.headers.host, activePort);

    if (options.fetchFn) {
      await forwardWithCustomFetch(req, res, upstreamTarget, proxyOrigin, forwardHeaders, options.fetchFn);
    } else {
      await forwardWithNodeHttp(req, res, upstreamTarget, proxyOrigin, forwardHeaders);
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        activePort = addr.port;
      }
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, '127.0.0.1');
  });

  if (isSelfProxyUpstream(upstreamBase, activePort)) {
    await new Promise<void>((resolve) => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });
    throw new Error(
      `Self-proxy loop detected: --proxy "${upstreamBase.toString()}" targets this proxy's own listening port (${activePort}).`
    );
  }

  if (watchEnabled && fs.existsSync(watchDir)) {
    const onFileChange = (_eventType: string, filename: string | Buffer | null) => {
      const changed = shouldHandleWatchChange(filename);
      if (!changed || closed) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void triggerAudit(lastAuditedPath, 'watch', changed);
      }, debounceMs);
    };

    try {
      watcher = fs.watch(watchDir, { recursive: true }, onFileChange);
    } catch {
      try {
        watcher = fs.watch(watchDir, onFileChange);
      } catch {
        // Watch unavailable on restricted filesystem; proxy continues cleanly.
      }
    }
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (watcher) {
      watcher.close();
      watcher = undefined;
    }
    await new Promise<void>((resolve) => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });
  }

  return {
    server,
    port: activePort,
    proxyId: proxyInstanceId,
    proxyUrl: `http://127.0.0.1:${activePort}`,
    upstreamUrl: upstreamBase.toString().replace(/\/$/, ''),
    getState,
    triggerAudit,
    close,
  };
}

export async function devCommand(options: DevProxyOptions): Promise<DevProxyHandle> {
  if (!options.quiet) {
    console.log(getAsciiBanner());
  }

  const handle = await startDevProxyServer(options);

  if (!options.quiet) {
    console.log(pc.bold(pc.cyan('  ⚡ AgentLens Live Dev Proxy Running\n')));
    console.log(`  ${pc.gray('Proxy URL:')}     ${pc.green(handle.proxyUrl)}`);
    console.log(`  ${pc.gray('Upstream:')}      ${handle.upstreamUrl}`);
    console.log(`  ${pc.gray('Status API:')}    ${handle.proxyUrl}/__agentlens/status`);
    console.log(
      `  ${pc.gray('File Watcher:')}  ${options.watch === false ? 'disabled' : `watching ${path.resolve(process.cwd(), options.path ?? '.')}`}`
    );
    console.log(pc.gray('\n  Open the Proxy URL or press Ctrl+C to stop.\n'));
  }

  return handle;
}
