/**
 * Automated Sitemap.xml & Sitemap Index Crawler (sitemap.ts)
 *
 * Implements Issue #12: discovers page URLs across sitemap.xml / <sitemapindex>
 * documents (including gzip-compressed .xml.gz) and concurrently audits pages
 * with configurable concurrency limits, rate-limiting, SSRF/redirect guards, and origin-cached robots.txt.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  auditAndScore,
  isSafePublicHostname,
  readResponseBytesWithLimit,
  readResponseTextWithLimit,
} from '@agentlens/core';
import { safeNodeFetchWithGuards } from '@agentlens/core/build';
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
  allowPrivate?: boolean;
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
  allowPrivate?: boolean;
  onProgress?: (completed: number, total: number, current: BatchPageAudit) => void;
}

const DEFAULT_CRAWLER_UA =
  'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)';
const MAX_SITEMAP_OR_HTML_BYTES = 2 * 1024 * 1024; // 2 MB

const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(raw: string): string {
  // Strip outer CDATA wrapper if present and decode entities in a single non-re-entrant pass
  const stripped = raw.trim().replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1');
  return stripped
    .replace(/&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi, (full, named, dec, hex) => {
      if (named) {
        return NAMED_XML_ENTITIES[String(named).toLowerCase()] ?? full;
      }
      const codePoint = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
      return full;
    })
    .trim();
}

function extractLocValues(fragment: string): string[] {
  const results: string[] = [];
  const locRegex = /<(?:[a-z_][\w.-]*:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?loc>/gi;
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
 * Parses standard XML `<urlset>` sitemaps and `<sitemapindex>` files deterministically
 * (supporting optional XML namespace prefixes, CDATA blocks, comments, and numeric/named entities).
 */
export function parseSitemapXml(xmlText: string): ParsedSitemapXml {
  // Extract CDATA placeholders first so HTML comments inside CDATA aren't stripped and comments outside are
  const cdataPlaceholders: string[] = [];
  const protectedCdata = xmlText.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (match) => {
    const idx = cdataPlaceholders.push(match) - 1;
    return `__AGENTLENS_CDATA_${idx}__`;
  });
  const withoutComments = protectedCdata
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/__AGENTLENS_CDATA_(\d+)__/g, (_m, idx) => cdataPlaceholders[Number(idx)] ?? '');

  const urls: string[] = [];
  const childSitemaps: string[] = [];

  const sitemapTagRegex =
    /<(?:[a-z_][\w.-]*:)?sitemap(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?sitemap>/gi;
  let sitemapMatch: RegExpExecArray | null;
  while ((sitemapMatch = sitemapTagRegex.exec(withoutComments)) !== null) {
    childSitemaps.push(...extractLocValues(sitemapMatch[1] ?? ''));
  }

  const urlTagRegex =
    /<(?:[a-z_][\w.-]*:)?url(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?url>/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlTagRegex.exec(withoutComments)) !== null) {
    urls.push(...extractLocValues(urlMatch[1] ?? ''));
  }

  // Handle minimal `<urlset>` / custom feeds where <loc> is not wrapped inside <url> or <sitemap>
  if (urls.length === 0 && childSitemaps.length === 0) {
    const allLocs = extractLocValues(withoutComments);
    if (/<(?:[a-z_][\w.-]*:)?sitemapindex[\s>]/i.test(withoutComments)) {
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
    return zlib.gunzipSync(buf, { maxOutputLength: MAX_SITEMAP_OR_HTML_BYTES }).toString('utf8');
  }
  if (buf.length > MAX_SITEMAP_OR_HTML_BYTES) {
    throw new Error(`Sitemap payload exceeds ${MAX_SITEMAP_OR_HTML_BYTES} byte limit.`);
  }
  return buf.toString('utf8');
}

function normalizeCandidateTarget(
  candidate: string,
  parentSource: string,
  parentIsLocal: boolean,
  baseLocalDirReal: string | null,
  allowPrivate: boolean
): { resolved: string; isLocal: boolean } | null {
  if (isHttpUrl(candidate)) {
    const parsed = new URL(candidate);
    if (!allowPrivate && !isSafePublicHostname(parsed.hostname)) {
      return null;
    }
    return { resolved: parsed.toString(), isLocal: false };
  }

  // Security guard: remote HTTP sitemaps may never point to local filesystem paths or file:// URIs
  if (!parentIsLocal || !baseLocalDirReal || /^file:/i.test(candidate)) {
    return null;
  }

  const resolvedPath = path.resolve(path.dirname(parentSource), candidate);
  const candidateReal = fs.existsSync(resolvedPath)
    ? fs.realpathSync(resolvedPath)
    : resolvedPath;
  const rel = path.relative(baseLocalDirReal, candidateReal);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return { resolved: candidateReal, isLocal: true };
}

async function fetchGuardedContent(
  url: string,
  fetchFn: typeof fetch | undefined,
  timeoutMs: number,
  accept: string,
  allowPrivate: boolean,
  maxBytes = MAX_SITEMAP_OR_HTML_BYTES,
  isGzipSitemap = false
): Promise<{ ok: boolean; status: number; statusText: string; text: string; finalUrl: string }> {
  const { response, finalUrl } = await safeNodeFetchWithGuards(url, {
    fetchFn,
    timeoutMs,
    maxRedirects: 3,
    maxBytes,
    allowPrivate,
    headers: {
      'User-Agent': DEFAULT_CRAWLER_UA,
      Accept: accept,
      'Cache-Control': 'no-cache, no-store',
    },
  });

  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // ignore
    }
    return { ok: false, status: response.status, statusText: response.statusText, text: '', finalUrl };
  }

  if (isGzipSitemap) {
    const bytes = await readResponseBytesWithLimit(response, maxBytes);
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      text: maybeGunzipBuffer(buf),
      finalUrl,
    };
  }

  const text = await readResponseTextWithLimit(response, maxBytes);
  return {
    ok: true,
    status: response.status,
    statusText: response.statusText,
    text,
    finalUrl,
  };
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
  const fetchFn = options.fetchFn;
  const timeoutMs = options.timeoutMs ?? 15000;
  const allowPrivate = options.allowPrivate ?? false;

  const localRootPath = !isHttpUrl(sitemapSource) ? path.resolve(process.cwd(), sitemapSource) : null;
  const rootIsLocal = Boolean(
    localRootPath && fs.existsSync(localRootPath) && fs.statSync(localRootPath).isFile()
  );

  if (!rootIsLocal && !isHttpUrl(sitemapSource)) {
    throw new Error(`Invalid or unreachable sitemap source: ${sitemapSource}`);
  }

  const baseLocalDirReal =
    rootIsLocal && localRootPath ? fs.realpathSync(path.dirname(localRootPath)) : null;
  const startSource =
    rootIsLocal && localRootPath ? fs.realpathSync(localRootPath) : sitemapSource;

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
      try {
        if (!fs.existsSync(current.source) || !fs.statSync(current.source).isFile()) {
          if (current.depth === 0) {
            throw new Error(`Local sitemap file not found: ${current.source}`);
          }
          continue;
        }
        xmlText = maybeGunzipBuffer(fs.readFileSync(current.source));
      } catch (err) {
        if (current.depth === 0) throw err;
        continue;
      }
    } else {
      const response = await fetchGuardedContent(
        current.source,
        fetchFn,
        timeoutMs,
        'application/xml,text/xml,application/xhtml+xml,*/*',
        allowPrivate,
        MAX_SITEMAP_OR_HTML_BYTES,
        true
      );
      if (!response.ok) {
        if (current.depth === 0) {
          throw new Error(
            `Failed to fetch sitemap (${response.status} ${response.statusText}): ${current.source}`
          );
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
        baseLocalDirReal,
        allowPrivate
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
          baseLocalDirReal,
          allowPrivate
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
  const fetchFn = options.fetchFn;
  const timeoutMs = options.timeoutMs ?? 15000;
  const allowPrivate = options.allowPrivate ?? false;

  const robotsCache = new Map<string, Promise<string | null>>();

  const getRobotsForOrigin = (origin: string): Promise<string | null> => {
    const existing = robotsCache.get(origin);
    if (existing) return existing;

    const promise = fetchGuardedContent(
      `${origin}/robots.txt`,
      fetchFn,
      Math.min(timeoutMs, 8000),
      'text/plain,*/*',
      allowPrivate,
      512 * 1024,
      false
    )
      .then((res) => {
        if (res.ok) return res.text;
        if (res.status === 404 || res.status === 410) return null;
        // Transient HTTP errors (429/5xx) should not permanently poison the origin cache
        robotsCache.delete(origin);
        return null;
      })
      .catch(() => {
        robotsCache.delete(origin);
        return null;
      });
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
            fetchGuardedContent(
              target,
              fetchFn,
              timeoutMs,
              'text/html,application/xhtml+xml,*/*',
              allowPrivate,
              MAX_SITEMAP_OR_HTML_BYTES,
              false
            ),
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
          targetUrlForReport = htmlResponse.finalUrl;
        }

        let hydratedHtml = rawHtml;
        let renderedVia: string | null = null;
        if (options.render) {
          const renderResult = await renderHydratedDom(targetUrlForReport, { timeoutMs });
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
