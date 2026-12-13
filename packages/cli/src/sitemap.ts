/**
 * Automated Sitemap.xml & Sitemap Index Crawler (sitemap.ts)
 *
 * Implements Issue #12: discovers page URLs across sitemap.xml / <sitemapindex>
 * documents (including gzip-compressed .xml.gz) and concurrently audits pages
 * with configurable concurrency limits, rate-limiting, and origin-cached robots.txt.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { auditAndScore } from '@agentlens/core';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';
import { renderHydratedDom } from './render.js';

export interface ParsedSitemapXml {
  urls: string[];
  childSitemaps: string[];
}

export interface SitemapDiscoveryOptions {
  limit?: number;
  maxDepth?: number;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface SitemapDiscoveryResult {
  sitemapSource: string;
  scannedSitemaps: string[];
  urls: string[];
  totalFoundBeforeLimit: number;
  truncated: boolean;
}

export interface BatchPageAudit {
  url: string;
  ok: boolean;
  statusCode?: number;
  error?: string;
  report?: AgentLensReport;
  renderedVia?: string | null;
}

export interface SitemapBatchOptions {
  concurrency?: number;
  delayMs?: number;
  render?: boolean;
  ncsConfig?: FactsConfig['ncs'];
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  onProgress?: (completed: number, total: number, current: BatchPageAudit) => void;
}

const DEFAULT_CRAWLER_UA =
  'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)';

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .trim();
}

function extractLocValues(fragment: string): string[] {
  const results: string[] = [];
  const locRegex = /<loc(?:\s[^>]*)?>([\s\S]*?)<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = locRegex.exec(fragment)) !== null) {
    const cleaned = decodeXmlEntities(match[1] ?? '');
    if (cleaned.length > 0) {
      results.push(cleaned);
    }
  }
  return results;
}

/**
 * Parses standard XML `<urlset>` sitemaps and `<sitemapindex>` files deterministically.
 */
export function parseSitemapXml(xmlText: string): ParsedSitemapXml {
  const withoutComments = xmlText.replace(/<!--[\s\S]*?-->/g, '');
  const urls: string[] = [];
  const childSitemaps: string[] = [];

  const sitemapTagRegex = /<sitemap(?:\s[^>]*)?>([\s\S]*?)<\/sitemap>/gi;
  let sitemapMatch: RegExpExecArray | null;
  while ((sitemapMatch = sitemapTagRegex.exec(withoutComments)) !== null) {
    childSitemaps.push(...extractLocValues(sitemapMatch[1] ?? ''));
  }

  const urlTagRegex = /<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlTagRegex.exec(withoutComments)) !== null) {
    urls.push(...extractLocValues(urlMatch[1] ?? ''));
  }

  // Handle minimal `<urlset>` / custom feeds where <loc> is not wrapped inside <url> or <sitemap>
  if (urls.length === 0 && childSitemaps.length === 0) {
    const allLocs = extractLocValues(withoutComments);
    if (/<sitemapindex[\s>]/i.test(withoutComments)) {
      childSitemaps.push(...allLocs);
    } else {
      urls.push(...allLocs);
    }
  }

  return { urls, childSitemaps };
}

function isHttpUrl(input: string): boolean {
  try {
    const parsed = new URL(input);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function maybeGunzipBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf).toString('utf8');
  }
  return buf.toString('utf8');
}

function normalizeCandidateTarget(
  candidate: string,
  parentSource: string,
  parentIsLocal: boolean,
  baseLocalDir: string | null
): { resolved: string; isLocal: boolean } | null {
  if (isHttpUrl(candidate)) {
    return { resolved: candidate, isLocal: false };
  }

  // Security guard: remote HTTP sitemaps may never point to local filesystem paths or file:// URIs
  if (!parentIsLocal || !baseLocalDir) {
    return null;
  }

  if (/^file:/i.test(candidate)) {
    return null;
  }

  const resolvedPath = path.resolve(path.dirname(parentSource), candidate);
  const rel = path.relative(baseLocalDir, resolvedPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return { resolved: resolvedPath, isLocal: true };
}

async function fetchTextWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  accept: string
): Promise<{ ok: boolean; status: number; statusText: string; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: {
        'User-Agent': DEFAULT_CRAWLER_UA,
        Accept: accept,
        'Cache-Control': 'no-cache, no-store',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, statusText: res.statusText, text: '' };
    }
    const rawBuf = Buffer.from(await res.arrayBuffer());
    return {
      ok: true,
      status: res.status,
      statusText: res.statusText,
      text: maybeGunzipBuffer(rawBuf),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves either `--sitemap https://example.com/sitemap.xml`, `--sitemap ./sitemap.xml`,
 * or bare `--sitemap` alongside a positional URL (`https://example.com` -> `https://example.com/sitemap.xml`).
 */
export function resolveSitemapSourceInput(
  sitemapFlag: boolean | string | undefined,
  positionalUrl?: string
): string {
  if (typeof sitemapFlag === 'string' && sitemapFlag.trim().length > 0) {
    return sitemapFlag.trim();
  }
  if (positionalUrl && positionalUrl.trim().length > 0) {
    const trimmed = positionalUrl.trim();
    if (/\.xml(\.gz)?(\?.*)?$/i.test(trimmed)) {
      return trimmed;
    }
    const parsed = new URL(trimmed);
    return `${parsed.origin}/sitemap.xml`;
  }
  throw new Error('Missing sitemap URL or file path for --sitemap.');
}

/**
 * Recursively discovers page URLs across `<urlset>` and `<sitemapindex>` feeds
 * with cycle protection and early stopping once `limit` is reached.
 */
export async function discoverSitemapUrls(
  sitemapSource: string,
  options: SitemapDiscoveryOptions = {}
): Promise<SitemapDiscoveryResult> {
  const limit = Math.max(1, options.limit ?? 50);
  const maxDepth = Math.max(0, options.maxDepth ?? 2);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15000;

  const localRootPath = !isHttpUrl(sitemapSource) ? path.resolve(process.cwd(), sitemapSource) : null;
  const rootIsLocal = Boolean(
    localRootPath && fs.existsSync(localRootPath) && fs.statSync(localRootPath).isFile()
  );

  if (!rootIsLocal && !isHttpUrl(sitemapSource)) {
    throw new Error(`Invalid or unreachable sitemap source: ${sitemapSource}`);
  }

  const baseLocalDir = rootIsLocal && localRootPath ? path.dirname(localRootPath) : null;
  const startSource = rootIsLocal && localRootPath ? localRootPath : sitemapSource;

  const visitedSitemaps = new Set<string>();
  const scannedSitemaps: string[] = [];
  const discoveredSet = new Set<string>();
  const discoveredUrls: string[] = [];
  let totalFoundBeforeLimit = 0;

  interface QueueItem {
    source: string;
    isLocal: boolean;
    depth: number;
  }

  const queue: QueueItem[] = [{ source: startSource, isLocal: rootIsLocal, depth: 0 }];

  while (queue.length > 0 && discoveredUrls.length < limit) {
    const current = queue.shift();
    if (!current || visitedSitemaps.has(current.source)) {
      continue;
    }
    visitedSitemaps.add(current.source);

    let xmlText = '';
    if (current.isLocal) {
      xmlText = maybeGunzipBuffer(fs.readFileSync(current.source));
    } else {
      const response = await fetchTextWithTimeout(
        current.source,
        fetchFn,
        timeoutMs,
        'application/xml,text/xml,application/xhtml+xml,*/*'
      );
      if (!response.ok) {
        if (current.depth === 0) {
          throw new Error(`Failed to fetch sitemap (${response.status} ${response.statusText}): ${current.source}`);
        }
        continue;
      }
      xmlText = response.text;
    }

    scannedSitemaps.push(current.source);
    const parsed = parseSitemapXml(xmlText);

    for (const candidateUrl of parsed.urls) {
      const normalized = normalizeCandidateTarget(
        candidateUrl,
        current.source,
        current.isLocal,
        baseLocalDir
      );
      if (!normalized) continue;
      if (!discoveredSet.has(normalized.resolved)) {
        discoveredSet.add(normalized.resolved);
        totalFoundBeforeLimit += 1;
        if (discoveredUrls.length < limit) {
          discoveredUrls.push(normalized.resolved);
        }
      }
    }

    if (current.depth < maxDepth && discoveredUrls.length < limit) {
      for (const childLoc of parsed.childSitemaps) {
        const normalizedChild = normalizeCandidateTarget(
          childLoc,
          current.source,
          current.isLocal,
          baseLocalDir
        );
        if (normalizedChild && !visitedSitemaps.has(normalizedChild.resolved)) {
          queue.push({
            source: normalizedChild.resolved,
            isLocal: normalizedChild.isLocal,
            depth: current.depth + 1,
          });
        }
      }
    }
  }

  return {
    sitemapSource: startSource,
    scannedSitemaps,
    urls: discoveredUrls,
    totalFoundBeforeLimit,
    truncated: totalFoundBeforeLimit > discoveredUrls.length,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Audits a batch of discovered URLs using a concurrency-limited worker pool,
 * per-worker rate limiting, and origin-cached `robots.txt` retrieval.
 */
export async function crawlSitemapBatch(
  urls: string[],
  options: SitemapBatchOptions = {}
): Promise<BatchPageAudit[]> {
  if (urls.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, Math.min(20, options.concurrency ?? 5));
  const delayMs = Math.max(0, options.delayMs ?? 100);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15000;

  const robotsCache = new Map<string, Promise<string | null>>();

  const getRobotsForOrigin = (origin: string): Promise<string | null> => {
    const existing = robotsCache.get(origin);
    if (existing) return existing;

    const promise = fetchTextWithTimeout(`${origin}/robots.txt`, fetchFn, timeoutMs, 'text/plain,*/*')
      .then((res) => (res.ok ? res.text : null))
      .catch(() => null);
    robotsCache.set(origin, promise);
    return promise;
  };

  const results: Array<BatchPageAudit | undefined> = new Array(urls.length);
  let nextIndex = 0;
  let completedCount = 0;

  async function worker(): Promise<void> {
    let firstInWorker = true;
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= urls.length) {
        return;
      }

      const target = urls[idx];
      if (!target) continue;

      if (!firstInWorker && delayMs > 0) {
        await sleep(delayMs);
      }
      firstInWorker = false;

      let item: BatchPageAudit;
      try {
        let rawHtml = '';
        let targetUrlForReport = target;
        let robotsTxt: string | null = null;

        if (!isHttpUrl(target)) {
          const resolvedLocal = path.resolve(target);
          rawHtml = fs.readFileSync(resolvedLocal, 'utf8');
          targetUrlForReport = pathToFileURL(resolvedLocal).href;
          const localRobots = path.join(path.dirname(resolvedLocal), 'robots.txt');
          if (fs.existsSync(localRobots) && fs.statSync(localRobots).isFile()) {
            robotsTxt = fs.readFileSync(localRobots, 'utf8');
          }
        } else {
          const parsedUrl = new URL(target);
          const [htmlResponse, originRobots] = await Promise.all([
            fetchTextWithTimeout(target, fetchFn, timeoutMs, 'text/html,application/xhtml+xml,*/*'),
            getRobotsForOrigin(parsedUrl.origin),
          ]);
          robotsTxt = originRobots;

          if (!htmlResponse.ok) {
            item = {
              url: target,
              ok: false,
              statusCode: htmlResponse.status,
              error: `HTTP ${htmlResponse.status} ${htmlResponse.statusText}`.trim(),
            };
            results[idx] = item;
            completedCount += 1;
            options.onProgress?.(completedCount, urls.length, item);
            continue;
          }
          rawHtml = htmlResponse.text;
        }

        let hydratedHtml = rawHtml;
        let renderedVia: string | null = null;
        if (options.render) {
          const renderResult = await renderHydratedDom(targetUrlForReport);
          if (renderResult.success && renderResult.html) {
            hydratedHtml = renderResult.html;
            renderedVia = renderResult.renderedVia;
          }
        }

        const report = auditAndScore({
          targetUrl: targetUrlForReport,
          rawHtml,
          hydratedHtml,
          robotsTxt,
          ncsConfig: options.ncsConfig,
        });

        item = {
          url: target,
          ok: true,
          statusCode: 200,
          report,
          renderedVia,
        };
      } catch (err) {
        item = {
          url: target,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      results[idx] = item;
      completedCount += 1;
      options.onProgress?.(completedCount, urls.length, item);
    }
  }

  const workerCount = Math.min(concurrency, urls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results.filter((entry): entry is BatchPageAudit => entry !== undefined);
}
