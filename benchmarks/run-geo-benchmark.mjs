#!/usr/bin/env node
/**
 * GEO 1000 Benchmark Runner (benchmarks/run-geo-benchmark.mjs)
 *
 * Audits the curated public domain catalog cleanly using @agentlens/core
 * (SSRF-safe manual redirect fetch, bounded payload reads, RFC 9309 robots)
 * and optional headless Dual-DOM rendering (--render) via agentlens CLI.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  auditAndScore,
  isSafePublicHostname,
  readResponseTextWithLimit,
  safeFetchWithGuards,
  validatePublicHttpUrl,
} from '../packages/core/dist/index.mjs';
import { renderHydratedDom } from '../packages/cli/dist/index.mjs';
import {
  computeLeaderboardStats,
  extractFailureTags,
  generateLeaderboardMarkdown,
  sortAndRankEntries,
} from './benchmark-core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 512 * 1024;

function parseArgs(argv) {
  const opts = {
    input: path.join(__dirname, 'domains.json'),
    out: path.join(__dirname, 'geo-1000-results.json'),
    studioOut: path.join(ROOT_DIR, 'apps/studio/src/data/geo1000Snapshot.json'),
    markdownOut: path.join(__dirname, 'GEO-LEADERBOARD.md'),
    limit: 1000,
    concurrency: 5,
    timeoutMs: 15000,
    renderTimeoutMs: 18000,
    render: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--render') opts.render = true;
    else if (arg === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (arg === '--studio-out' && argv[i + 1]) opts.studioOut = path.resolve(argv[++i]);
    else if (arg === '--markdown-out' && argv[i + 1]) opts.markdownOut = path.resolve(argv[++i]);
    else if (arg === '--limit' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1) opts.limit = n;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1 && n <= 20) opts.concurrency = n;
    } else if (arg === '--timeout' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 2000) opts.timeoutMs = n;
    }
  }
  return opts;
}

async function auditSingleDomain(item, opts) {
  const rawInput = item.url || `https://${item.domain}/`;
  const parsedTarget = validatePublicHttpUrl(rawInput);
  if (!isSafePublicHostname(parsedTarget.hostname)) {
    throw new Error(`Unsafe hostname skipped: ${parsedTarget.hostname}`);
  }

  const { response: htmlRes, finalUrl } = await safeFetchWithGuards(parsedTarget.toString(), {
    timeoutMs: opts.timeoutMs,
    maxRedirects: 5,
    allowPrivate: false,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (!htmlRes.ok) {
    try {
      await htmlRes.body?.cancel();
    } catch {
      // ignore
    }
    const err = new Error(`HTTP ${htmlRes.status} ${htmlRes.statusText}`.trim());
    err.statusCode = htmlRes.status;
    throw err;
  }

  const finalOrigin = new URL(finalUrl).origin;
  const [rawHtml, robotsOutcome] = await Promise.all([
    readResponseTextWithLimit(htmlRes, MAX_HTML_BYTES),
    safeFetchWithGuards(`${finalOrigin}/robots.txt`, {
      timeoutMs: Math.min(8000, opts.timeoutMs),
      maxRedirects: 3,
      allowPrivate: false,
      headers: { 'User-Agent': 'AgentLens-AuditBot/1.0' },
    }).catch(() => null),
  ]);

  let robotsTxt = null;
  if (robotsOutcome?.response?.ok) {
    try {
      robotsTxt = await readResponseTextWithLimit(robotsOutcome.response, MAX_ROBOTS_BYTES);
    } catch {
      robotsTxt = null;
    }
  }

  let hydratedHtml = rawHtml;
  let renderedVia = null;
  if (opts.render) {
    const renderRes = await renderHydratedDom(finalUrl, {
      timeoutMs: opts.renderTimeoutMs,
      waitUntil: 'domcontentloaded',
      settleDelayMs: 500,
    });
    if (renderRes.success && renderRes.html) {
      hydratedHtml = renderRes.html;
      renderedVia = renderRes.renderedVia;
    }
  }

  const auditedAt = new Date().toISOString();
  const report = auditAndScore({
    targetUrl: finalUrl,
    rawHtml,
    hydratedHtml,
    robotsTxt,
  });

  const ruleIds = Array.from(new Set(report.deductions.map((d) => d.ruleId)));

  return {
    domain: item.domain,
    name: item.name,
    category: item.category,
    url: finalUrl,
    sFetch: report.sFetch,
    sRender: report.sRender,
    blindnessGap: report.blindnessGap,
    status: report.status,
    ghostCount: report.ghostElements.length,
    hardGatesTriggered: report.hardGatesTriggered,
    ruleIds,
    failureTags: extractFailureTags(ruleIds),
    dualDomRendered: Boolean(renderedVia),
    renderedVia,
    pillars: {
      robots: report.pillars.robots.score,
      renderParity: report.pillars.renderParity.score,
      quotability: report.pillars.quotability.score,
      jsonld: report.pillars.jsonld.score,
      entityFreshness: report.pillars.entityFreshness.score,
      negativeBoundaries: report.pillars.negativeBoundaries.score,
      continuity: report.pillars.continuity.score,
    },
    auditedAt,
  };
}

export async function runGeoBenchmark(options = {}) {
  const catalogRaw = JSON.parse(fs.readFileSync(options.input, 'utf8'));
  const targetList = (catalogRaw.domains ?? []).slice(0, options.limit ?? 1000);
  const concurrency = Math.max(1, Math.min(20, options.concurrency ?? 5));

  const succeeded = [];
  const skippedDomains = [];
  let cursor = 0;

  async function worker() {
    while (cursor < targetList.length) {
      const idx = cursor;
      cursor += 1;
      const item = targetList[idx];
      if (!item) continue;
      try {
        const entry = await auditSingleDomain(item, options);
        succeeded.push(entry);
        console.log(
          `  ✔ [${idx + 1}/${targetList.length}] ${entry.domain.padEnd(24)} S_fetch=${String(entry.sFetch).padStart(3)} S_render=${String(entry.sRender).padStart(3)} ΔS=${entry.blindnessGap} (${entry.renderedVia || 'static'})`
        );
      } catch (err) {
        const statusCode =
          typeof err?.statusCode === 'number' ? err.statusCode : undefined;
        const message = err instanceof Error ? err.message : String(err);
        skippedDomains.push({
          domain: item.domain,
          name: item.name,
          category: item.category,
          statusCode: statusCode ?? null,
          error: message.slice(0, 140),
        });
        console.warn(
          `  ⚠ [${idx + 1}/${targetList.length}] ${item.domain.padEnd(24)} skipped (${message.slice(0, 60)})`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const rankedEntries = sortAndRankEntries(succeeded);
  const stats = computeLeaderboardStats(
    rankedEntries,
    skippedDomains,
    catalogRaw.catalogTarget ?? 1000
  );

  const snapshot = {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    renderMode: options.render ? 'dual-dom-chromium' : 'static-ssr',
    stats,
    entries: rankedEntries,
    skippedDomains,
  };

  if (options.out) {
    fs.mkdirSync(path.dirname(options.out), { recursive: true });
    fs.writeFileSync(options.out, JSON.stringify(snapshot, null, 2), 'utf8');
  }
  if (options.studioOut) {
    fs.mkdirSync(path.dirname(options.studioOut), { recursive: true });
    fs.writeFileSync(options.studioOut, JSON.stringify(snapshot, null, 2), 'utf8');
  }
  if (options.markdownOut) {
    fs.mkdirSync(path.dirname(options.markdownOut), { recursive: true });
    fs.writeFileSync(options.markdownOut, generateLeaderboardMarkdown(snapshot), 'utf8');
  }

  return snapshot;
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  console.log(
    `🚀 Running AgentLens GEO 1000 Benchmark (concurrency=${opts.concurrency}, render=${opts.render})...`
  );
  runGeoBenchmark(opts)
    .then((snap) => {
      console.log(
        `\n✅ Benchmark Complete: ${snap.stats.auditedCount} live domains ranked (${snap.stats.dualDomCount} Dual-DOM), ${snap.stats.skippedCount} skipped.`
      );
      console.log(
        `   Median S_fetch=${snap.stats.medianSFetch}/100 | Median S_render=${snap.stats.medianSRender}/100 | Median Gap=${snap.stats.medianBlindnessGap} pts`
      );
    })
    .catch((err) => {
      console.error('Benchmark runner failed:', err);
      process.exit(1);
    });
}
