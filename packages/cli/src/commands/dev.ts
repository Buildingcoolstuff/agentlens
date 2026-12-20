import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { auditAndScore } from '@agentlens/core';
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
  proxyUrl: string;
  upstreamUrl: string;
  getState: () => DevProxyState;
  triggerAudit: (pathname?: string, trigger?: 'proxy' | 'watch' | 'manual', changedFile?: string) => Promise<DevAuditSnapshot | null>;
  close: () => Promise<void>;
}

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
  'content-length',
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
  'content-encoding',
  'content-length',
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
  let parsed: URL;
  try {
    parsed = new URL(rawProxy.trim());
  } catch {
    throw new Error(`Invalid --proxy URL "${rawProxy}". Expected http://localhost:3000 or another valid HTTP(S) URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported proxy protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }
  return parsed;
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
  const fetchImpl = options.fetchFn ?? fetch;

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
      const res = await fetchImpl(robotsUrl, {
        headers: { 'User-Agent': 'AgentLens-DevProxy/1.0' },
        signal: AbortSignal.timeout(3000),
      });
      const text = res.ok ? await res.text() : null;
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
    const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
    const targetUrl = new URL(normalizedPath, upstreamBase).toString();
    try {
      const res = await fetchImpl(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(5000),
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml'))) {
        return null;
      }
      const html = await res.text();
      return await evaluateHtmlAndRecord(targetUrl, normalizedPath, html, trigger, changedFile);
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

  const server = http.createServer(async (req, res) => {
    const reqPath = req.url || '/';
    const parsedReqUrl = new URL(reqPath, 'http://127.0.0.1');

    if (parsedReqUrl.pathname === '/__agentlens/status' && (req.method === 'GET' || req.method === 'HEAD')) {
      const body = JSON.stringify(getState(), null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
      return;
    }

    const upstreamTarget = new URL(reqPath, upstreamBase);
    const forwardHeaders: Record<string, string> = {};
    for (const [key, val] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || val === undefined) continue;
      forwardHeaders[key] = Array.isArray(val) ? val.join(', ') : val;
    }
    forwardHeaders['host'] = upstreamBase.host;

    try {
      const body = await readIncomingBody(req);
      const upstreamRes = await fetchImpl(upstreamTarget.toString(), {
        method: req.method ?? 'GET',
        headers: forwardHeaders,
        body: body ? new Uint8Array(body) : undefined,
        redirect: 'manual',
      });

      const responseHeaders: Record<string, string | string[]> = {};
      upstreamRes.headers.forEach((value, key) => {
        if (!HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase())) {
          responseHeaders[key] = value;
        }
      });

      const payload = Buffer.from(await upstreamRes.arrayBuffer());
      const contentType = upstreamRes.headers.get('content-type') ?? '';
      const isHtml =
        contentType.includes('text/html') || contentType.includes('application/xhtml+xml');

      if (isHtml && payload.byteLength <= 5 * 1024 * 1024) {
        const snapshot = await evaluateHtmlAndRecord(
          upstreamTarget.toString(),
          `${upstreamTarget.pathname}${upstreamTarget.search}`,
          payload.toString('utf8'),
          'proxy'
        );
        responseHeaders['x-agentlens-s-fetch'] = String(snapshot.sFetch);
        responseHeaders['x-agentlens-s-render'] = String(snapshot.sRender);
        responseHeaders['x-agentlens-blindness-gap'] = String(snapshot.blindnessGap);
        responseHeaders['x-agentlens-status'] = snapshot.status;
        responseHeaders['x-agentlens-deductions'] = String(snapshot.deductionCount);
      }

      responseHeaders['content-length'] = String(payload.byteLength);
      res.writeHead(upstreamRes.status, responseHeaders);
      res.end(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          error: 'AgentLens dev proxy could not reach upstream server',
          upstream: upstreamTarget.toString(),
          detail: message,
        })
      );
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
