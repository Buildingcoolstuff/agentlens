import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pc from 'picocolors';
import {
  auditAndScore,
  isSafePublicHostname,
  readResponseTextWithLimit,
  validatePublicHttpUrl,
} from '@agentlens/core';
import { safeNodeFetchWithGuards } from '@agentlens/core/build';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';
import { generateBatchSarifReport, generateSarifReport } from '../sarif.js';
import { generateSvgBadge } from '../badge.js';
import { renderHydratedDom } from '../render.js';
import {
  compareWithBaseline,
  formatGitHubAnnotations,
  generateGitHubSummaryMarkdown,
  renderAsciiMeter,
  writeGitHubStepSummary,
  type BaselineComparison,
} from '../github.js';
import {
  crawlSitemapBatch,
  discoverSitemapUrls,
  resolveSitemapSourceInput,
  type BatchPageAudit,
} from '../sitemap.js';
import {
  aggregateBatchResults,
  generateBatchMarkdownReport,
  generateExecutiveSingleMarkdownReport,
  type BatchSitemapReport,
} from '../batch.js';

export interface AuditCommandOptions {
  sarif?: boolean | string;
  json?: boolean | string;
  markdown?: boolean | string;
  baseline?: string;
  maxGapIncrease?: string | number;
  threshold?: string;
  badge?: boolean;
  render?: boolean;
  commentMarker?: boolean;
  commentKey?: string;
  githubAnnotations?: boolean;
  exitOnFail?: boolean;
  sitemap?: boolean | string;
  limit?: string | number;
  concurrency?: string | number;
  delay?: string | number;
  format?: string;
  output?: string;
  fetchFn?: typeof fetch;
}

export interface AuditCommandResult {
  report: AgentLensReport;
  passed: boolean;
  comparison?: BaselineComparison;
  markdown: string;
  failureReasons: string[];
  batchReport?: BatchSitemapReport;
}

type ExportFormat = 'json' | 'md' | 'sarif';

function parseExportFormats(rawFormat?: string): Set<ExportFormat> {
  const formats = new Set<ExportFormat>();
  if (!rawFormat) return formats;

  for (const token of rawFormat.split(',')) {
    const normalized = token.trim().toLowerCase();
    if (!normalized) continue;
    if (normalized === 'all') {
      formats.add('json');
      formats.add('md');
      formats.add('sarif');
    } else if (normalized === 'json') {
      formats.add('json');
    } else if (normalized === 'md' || normalized === 'markdown') {
      formats.add('md');
    } else if (normalized === 'sarif') {
      formats.add('sarif');
    } else {
      console.warn(pc.yellow(`  ⚠ Ignoring unsupported --format option: "${normalized}" (expected json, md, sarif, or all)`));
    }
  }
  return formats;
}

function resolveOutputDir(rawOutputDir?: string): string {
  if (!rawOutputDir || rawOutputDir.trim().length === 0) {
    return process.cwd();
  }
  return path.resolve(process.cwd(), rawOutputDir.trim());
}

function resolveExportFilePath(
  flagValue: boolean | string | undefined,
  enabledViaFormat: boolean,
  outputDir: string,
  defaultFileName: string
): string | null {
  if (typeof flagValue === 'string' && flagValue.trim().length > 0) {
    const trimmed = flagValue.trim();
    return path.isAbsolute(trimmed) ? trimmed : path.resolve(outputDir, trimmed);
  }
  if (flagValue === true || enabledViaFormat) {
    return path.join(outputDir, defaultFileName);
  }
  return null;
}

function parsePositiveInt(
  value: string | number | undefined,
  fallback: number,
  min = 1,
  max = 500,
  label = 'option'
): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`Invalid integer value for ${label}: ${value}`);
    }
    return Math.max(min, Math.min(max, value));
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid integer value for ${label}: "${value}"`);
  }
  const parsed = Number(trimmed);
  return Math.max(min, Math.min(max, parsed));
}

function parseStrictNumberOption(
  value: string | number | undefined,
  fallback: number,
  min: number,
  max: number,
  label: string
): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`Invalid value for ${label}: expected a number between ${min} and ${max}.`);
    }
    return value;
  }
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid value for ${label}: "${value}". Expected a number between ${min} and ${max}.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid value for ${label}: expected a number between ${min} and ${max}.`);
  }
  return parsed;
}

function loadNcsConfig(localFilePath?: string): FactsConfig['ncs'] | undefined {
  const candidateConfigs = localFilePath
    ? [path.join(path.dirname(localFilePath), 'facts.config.json'), path.join(process.cwd(), 'facts.config.json')]
    : [path.join(process.cwd(), 'facts.config.json')];

  for (const configPath of candidateConfigs) {
    if (fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
      try {
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FactsConfig;
        if (cfg.ncs) {
          console.log(pc.gray(`  Loaded NCS boundaries from: ${path.relative(process.cwd(), configPath) || 'facts.config.json'}`));
          return cfg.ncs;
        }
      } catch {
        // ignore invalid config
      }
    }
  }
  return undefined;
}

function loadBaselineReport(baselinePath: string): AgentLensReport | null {
  const resolved = path.resolve(process.cwd(), baselinePath);
  if (!fs.existsSync(resolved)) {
    console.warn(pc.yellow(`  ⚠ Baseline report file not found: ${resolved}`));
    return null;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as Partial<AgentLensReport>;
    if (
      typeof parsed.sFetch !== 'number' ||
      typeof parsed.sRender !== 'number' ||
      typeof parsed.blindnessGap !== 'number'
    ) {
      console.warn(pc.yellow(`  ⚠ Invalid baseline report format in: ${resolved}`));
      return null;
    }
    return parsed as AgentLensReport;
  } catch (err) {
    console.warn(pc.yellow(`  ⚠ Failed to parse baseline report: ${String(err)}`));
    return null;
  }
}

function formatScoreBadge(label: string, score: number): string {
  if (score >= 80) return pc.bgGreen(pc.black(` ${label}: ${score}/100 `));
  if (score >= 60) return pc.bgYellow(pc.black(` ${label}: ${score}/100 `));
  return pc.bgRed(pc.white(` ${label}: ${score}/100 `));
}

function renderBatchProgressLine(completed: number, total: number, current: BatchPageAudit): void {
  const pct = total > 0 ? Math.round((completed / total) * 100) : 100;
  const bar = renderAsciiMeter(pct, 12);
  const shortUrl = current.url.length > 52 ? `${current.url.slice(0, 49)}...` : current.url;
  const statusSuffix =
    current.ok && current.report
      ? current.report.sFetch >= 80
        ? pc.green(`S_fetch ${current.report.sFetch}/100`)
        : current.report.sFetch >= 60
          ? pc.yellow(`S_fetch ${current.report.sFetch}/100`)
          : pc.red(`S_fetch ${current.report.sFetch}/100`)
      : pc.red(`ERR: ${current.error ?? 'failed'}`);

  const line = `  [${bar}] ${String(completed).padStart(String(total).length)}/${total} (${String(pct).padStart(3)}%) ${shortUrl.padEnd(52)} ${statusSuffix}`;
  if (process.stdout.isTTY) {
    process.stdout.write(`\r${line}\x1b[K${completed === total ? '\n' : ''}`);
  } else {
    console.log(line);
  }
}

async function runSitemapBatchAudit(
  positionalUrl: string | undefined,
  options: AuditCommandOptions,
  threshold: number
): Promise<AuditCommandResult> {
  const startedAt = Date.now();
  let limit = 50;
  let concurrency = 5;
  let delayMs = 100;
  let sitemapSource = '';

  try {
    limit = parsePositiveInt(options.limit, 50, 1, 500, '--limit');
    concurrency = parsePositiveInt(options.concurrency, 5, 1, 20, '--concurrency');
    delayMs = parsePositiveInt(options.delay, 100, 0, 10000, '--delay');
    sitemapSource = resolveSitemapSourceInput(options.sitemap, positionalUrl);
  } catch (err) {
    console.error(pc.red(`✖ ${err instanceof Error ? err.message : String(err)}`));
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
    throw err;
  }

  const formats = parseExportFormats(options.format);
  const outputDir = resolveOutputDir(options.output);

  console.log(pc.bold(pc.cyan(`\n🗺️  AgentLens — Batch Sitemap Domain Audit: ${pc.underline(sitemapSource)}`)));
  console.log(pc.gray(`  Limit: ${limit} URLs • Concurrency: ${concurrency} workers • Delay: ${delayMs}ms • Threshold: ${threshold}/100\n`));

  const discovery = await discoverSitemapUrls(sitemapSource, {
    limit,
    fetchFn: options.fetchFn,
  });

  if (discovery.urls.length === 0) {
    console.error(pc.red(`✖ No URLs discovered in sitemap: ${sitemapSource}`));
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
    throw new Error(`No URLs discovered in sitemap: ${sitemapSource}`);
  }

  console.log(
    pc.gray(
      `  Discovered ${discovery.totalFoundBeforeLimit} URL(s) across ${discovery.scannedSitemaps.length} sitemap file(s). Auditing ${discovery.urls.length}${discovery.truncated ? ` (capped by --limit ${limit})` : ''}...\n`
    )
  );

  const ncsConfig = loadNcsConfig();
  const pages = await crawlSitemapBatch(discovery.urls, {
    concurrency,
    delayMs,
    render: options.render,
    ncsConfig,
    fetchFn: options.fetchFn,
    onProgress: (completed, total, current) => renderBatchProgressLine(completed, total, current),
  });

  const batchReport = aggregateBatchResults(discovery.sitemapSource, pages, {
    scannedSitemaps: discovery.scannedSitemaps,
    totalDiscovered: discovery.totalFoundBeforeLimit,
    truncated: discovery.truncated,
    limit,
    concurrency,
    threshold,
    durationMs: Date.now() - startedAt,
  });

  console.log('');
  console.log(
    `  ${formatScoreBadge('Domain Median S_fetch', batchReport.medianSFetch)}  ${formatScoreBadge('Avg S_fetch', batchReport.averageSFetch)}  ${pc.gray(`Avg Gap: ΔS = ${batchReport.averageBlindnessGap} pts`)}`
  );
  console.log(
    pc.gray(
      `  Pages Audited: ${batchReport.auditedCount}/${batchReport.pages.length} • Passed Gate: ${batchReport.passedCount} • Below Gate: ${batchReport.failedGateCount} • Errors: ${batchReport.fetchErrorCount}`
    )
  );
  console.log('');
  console.log(pc.bold('📈 Domain S_fetch Distribution:'));
  console.log(`  🟢 Excellent (>=80):  [${renderAsciiMeter(Math.round((batchReport.distribution.excellent / Math.max(1, batchReport.auditedCount)) * 100))}] ${batchReport.distribution.excellent} page(s)`);
  console.log(`  🟡 Needs Work (60-79):[${renderAsciiMeter(Math.round((batchReport.distribution.needsWork / Math.max(1, batchReport.auditedCount)) * 100))}] ${batchReport.distribution.needsWork} page(s)`);
  console.log(`  🔴 Critical (<60):    [${renderAsciiMeter(Math.round((batchReport.distribution.critical / Math.max(1, batchReport.auditedCount)) * 100))}] ${batchReport.distribution.critical} page(s)`);

  if (batchReport.worstUrls.length > 0) {
    console.log(pc.bold(pc.yellow('\n🚨 Worst-Performing URLs (Top Priority Fixes):')));
    batchReport.worstUrls.forEach((entry, idx) => {
      console.log(
        `  #${idx + 1} [${entry.sFetch}/100 | Gap ΔS=${entry.blindnessGap}] ${entry.url} (${entry.topRuleId})`
      );
    });
  }

  const markdown = generateBatchMarkdownReport(batchReport);

  const jsonOutputPath = resolveExportFilePath(
    options.json,
    formats.has('json'),
    outputDir,
    'agentlens-batch-report.json'
  );
  if (jsonOutputPath) {
    fs.mkdirSync(path.dirname(jsonOutputPath), { recursive: true });
    fs.writeFileSync(jsonOutputPath, JSON.stringify(batchReport, null, 2), 'utf8');
    console.log(pc.green(`\n✔ Batch JSON report exported to: ${jsonOutputPath}`));
  }

  const markdownOutputPath = resolveExportFilePath(
    options.markdown,
    formats.has('md'),
    outputDir,
    'agentlens-batch-report.md'
  );
  if (markdownOutputPath) {
    fs.mkdirSync(path.dirname(markdownOutputPath), { recursive: true });
    fs.writeFileSync(markdownOutputPath, markdown, 'utf8');
    console.log(pc.green(`✔ Executive Markdown report exported to: ${markdownOutputPath}`));
  }

  const sarifOutputPath = resolveExportFilePath(
    options.sarif,
    formats.has('sarif'),
    outputDir,
    'agentlens-batch.sarif'
  );
  if (sarifOutputPath) {
    const succeededReports = batchReport.pages
      .map((p) => p.report)
      .filter((r): r is AgentLensReport => Boolean(r));
    const sarif = generateBatchSarifReport(succeededReports);
    fs.mkdirSync(path.dirname(sarifOutputPath), { recursive: true });
    fs.writeFileSync(sarifOutputPath, JSON.stringify(sarif, null, 2), 'utf8');
    console.log(pc.green(`✔ Batch SARIF v2.1.0 log exported to: ${sarifOutputPath}`));
  }

  if (options.badge !== false) {
    const badgePath = path.join(outputDir, 'agentlens-badge.svg');
    fs.mkdirSync(path.dirname(badgePath), { recursive: true });
    fs.writeFileSync(
      badgePath,
      generateSvgBadge(batchReport.medianSFetch, { label: 'Domain GEO' }),
      'utf8'
    );
    console.log(pc.gray(`\n✔ Dynamic SVG domain badge saved to: ${badgePath}`));
  }

  if (writeGitHubStepSummary(markdown)) {
    console.log(pc.green('✔ GitHub Actions Step Summary updated ($GITHUB_STEP_SUMMARY).'));
  }

  const failureReasons: string[] = [];
  if (batchReport.auditedCount === 0) {
    failureReasons.push('Zero sitemap pages completed auditing successfully.');
  }
  if (batchReport.fetchErrorCount > 0) {
    failureReasons.push(
      `${batchReport.fetchErrorCount} sitemap page(s) failed to fetch cleanly during crawl.`
    );
  }
  if (batchReport.medianSFetch < threshold) {
    failureReasons.push(
      `Domain Median S_fetch (${batchReport.medianSFetch}) is below required threshold (${threshold}).`
    );
  }
  const hardGatePages = batchReport.pages.filter(
    (p) => p.report && p.report.hardGatesTriggered.length > 0
  );
  if (hardGatePages.length > 0) {
    failureReasons.push(
      `${hardGatePages.length} page(s) triggered hard CI gates.`
    );
  }

  const passed = failureReasons.length === 0;
  console.log('\n' + '─'.repeat(64));
  if (!passed) {
    for (const reason of failureReasons) {
      console.error(pc.red(`✖ Batch Audit FAILED: ${reason}`));
    }
    console.error('');
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
  } else {
    console.log(
      pc.green(
        `✔ Batch Audit PASSED: Domain Median S_fetch (${batchReport.medianSFetch}) meets threshold (${threshold}).\n`
      )
    );
  }

  const representativeReport: AgentLensReport =
    batchReport.pages.find((p) => p.report)?.report ?? {
      targetUrl: batchReport.sitemapSource,
      auditedAt: batchReport.generatedAt,
      durationMs: batchReport.durationMs,
      sFetch: batchReport.medianSFetch,
      sRender: batchReport.averageSRender,
      blindnessGap: batchReport.averageBlindnessGap,
      status: passed ? 'pass' : 'fail',
      hardGatesTriggered: [],
      pillars: {
        robots: { score: 0, weight: 0.15, deductions: [], passedChecks: [] },
        renderParity: { score: 0, weight: 0.25, deductions: [], passedChecks: [] },
        quotability: { score: 0, weight: 0.15, deductions: [], passedChecks: [] },
        jsonld: { score: 0, weight: 0.15, deductions: [], passedChecks: [] },
        entityFreshness: { score: 0, weight: 0.1, deductions: [], passedChecks: [] },
        negativeBoundaries: { score: 0, weight: 0.1, deductions: [], passedChecks: [] },
        continuity: { score: 0, weight: 0.1, deductions: [], passedChecks: [] },
      },
      ghostElements: [],
      deductions: [],
    };

  return {
    report: representativeReport,
    passed,
    markdown,
    failureReasons,
    batchReport,
  };
}

export async function auditCommand(
  urlOrPath: string | undefined,
  options: AuditCommandOptions
): Promise<AuditCommandResult> {
  let threshold = 80;
  let maxGapIncrease = 10;
  try {
    threshold = parseStrictNumberOption(options.threshold, 80, 0, 100, '--threshold');
    maxGapIncrease = parseStrictNumberOption(
      options.maxGapIncrease,
      10,
      0,
      100,
      '--max-gap-increase'
    );
  } catch (err) {
    console.error(pc.red(`✖ ${err instanceof Error ? err.message : String(err)}`));
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
    throw err;
  }

  if (options.sitemap) {
    return runSitemapBatchAudit(urlOrPath, options, threshold);
  }

  if (!urlOrPath || urlOrPath.trim().length === 0) {
    const errMsg = 'Missing target URL/HTML path or --sitemap <url-or-file>.';
    console.error(pc.red(`✖ ${errMsg}`));
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
    throw new Error(errMsg);
  }

  const formats = parseExportFormats(options.format);
  const outputDir = resolveOutputDir(options.output);

  console.log(pc.bold(pc.cyan(`\n🔍 AgentLens — Auditing Target: ${pc.underline(urlOrPath)}\n`)));

  let rawHtml = '';
  let robotsTxt: string | null = null;
  let targetUrl = urlOrPath;

  const localFilePath = path.resolve(process.cwd(), urlOrPath);
  const isLocalFile = fs.existsSync(localFilePath) && fs.statSync(localFilePath).isFile();

  if (isLocalFile) {
    try {
      rawHtml = fs.readFileSync(localFilePath, 'utf8');
      targetUrl = pathToFileURL(localFilePath).href;
      console.log(pc.gray(`  Loaded local HTML file (${rawHtml.length} bytes)`));

      // Check for local robots.txt in same directory, public/, or project root
      const candidateRobots = [
        path.join(path.dirname(localFilePath), 'robots.txt'),
        path.join(process.cwd(), 'public', 'robots.txt'),
        path.join(process.cwd(), 'robots.txt'),
      ];
      for (const rPath of candidateRobots) {
        if (fs.existsSync(rPath) && fs.statSync(rPath).isFile()) {
          robotsTxt = fs.readFileSync(rPath, 'utf8');
          console.log(pc.gray(`  Loaded local robots.txt from: ${path.relative(process.cwd(), rPath)}`));
          break;
        }
      }
    } catch (err) {
      console.error(pc.red(`✖ Failed to read local file: ${String(err)}`));
      if (options.exitOnFail !== false) {
        process.exit(1);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  } else {
    // Remote HTTP / HTTPS URL with redirect/SSRF/size guards
    let parsedTarget: URL;
    try {
      parsedTarget = validatePublicHttpUrl(urlOrPath, {
        allowPrivate: true,
        allowAnyPort: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(pc.red(`✖ Invalid target URL: ${msg}`));
      if (options.exitOnFail !== false) {
        process.exit(1);
      }
      throw err instanceof Error ? err : new Error(msg);
    }

    const allowPrivateTarget = !isSafePublicHostname(parsedTarget.hostname);
    const allowCustomPort = allowPrivateTarget || Boolean(parsedTarget.port);

    try {
      const { response: res, finalUrl } = await safeNodeFetchWithGuards(parsedTarget.toString(), {
        fetchFn: options.fetchFn,
        timeoutMs: 20_000,
        maxRedirects: 5,
        maxBytes: 10 * 1024 * 1024,
        allowPrivate: allowPrivateTarget,
        allowAnyPort: allowCustomPort,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)',
          'Cache-Control': 'no-cache, no-store',
        },
      });

      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        const msg = `Failed to fetch URL: HTTP ${res.status} ${res.statusText}`;
        console.error(pc.red(`✖ ${msg}`));
        if (options.exitOnFail !== false) {
          process.exit(1);
        }
        throw new Error(msg);
      }

      targetUrl = finalUrl;
      rawHtml = await readResponseTextWithLimit(res, 10 * 1024 * 1024);
    } catch (err) {
      console.error(pc.red(`✖ Network fetch error: ${String(err)}`));
      if (options.exitOnFail !== false) {
        process.exit(1);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }

    // Fetch robots.txt
    try {
      const urlObj = new URL(targetUrl);
      const robotsPrivate = !isSafePublicHostname(urlObj.hostname);
      const { response: robotsRes } = await safeNodeFetchWithGuards(`${urlObj.origin}/robots.txt`, {
        fetchFn: options.fetchFn,
        timeoutMs: 5_000,
        maxRedirects: 3,
        maxBytes: 512 * 1024,
        allowPrivate: robotsPrivate,
        allowAnyPort: robotsPrivate || Boolean(urlObj.port),
        headers: { 'User-Agent': 'AgentLens-AuditBot/1.0' },
      });
      if (robotsRes.ok) {
        robotsTxt = await readResponseTextWithLimit(robotsRes, 512 * 1024);
      } else {
        try {
          await robotsRes.body?.cancel();
        } catch {
          // ignore
        }
      }
    } catch {
      // robots.txt fetch optional
    }
  }

  // Headless Browser Rendering (Dual-DOM Mode)
  let hydratedHtml = rawHtml;
  let renderInfo: string | null = null;
  let renderedVia: string | null = null;

  if (options.render) {
    console.log(pc.cyan('  🌐 Launching headless browser to capture hydrated DOM...'));
    const renderResult = await renderHydratedDom(targetUrl);
    if (renderResult.success && renderResult.html) {
      hydratedHtml = renderResult.html;
      renderedVia = renderResult.renderedVia;
      renderInfo = `${renderResult.renderedVia} (${renderResult.durationMs}ms, ${hydratedHtml.length} bytes)`;
      console.log(pc.gray(`  ✔ Hydrated DOM captured via ${renderInfo}`));
    } else {
      console.warn(pc.yellow(`  ⚠ Headless render skipped: ${renderResult.error ?? 'Unknown error'}`));
      console.warn(pc.gray('    Falling back to static raw HTML for audit.'));
    }
  }

  const ncsConfig = loadNcsConfig(isLocalFile ? localFilePath : undefined);

  // Execute deterministic scorer
  const report = auditAndScore({
    targetUrl,
    rawHtml,
    hydratedHtml,
    robotsTxt,
    ncsConfig,
  });

  // Baseline comparison if --baseline provided
  let comparison: BaselineComparison | undefined;
  if (options.baseline) {
    const baselineReport = loadBaselineReport(options.baseline);
    if (baselineReport) {
      comparison = compareWithBaseline(report, baselineReport, maxGapIncrease);
    }
  }

  // Print Header Scores
  const fetchBadge = formatScoreBadge('S_fetch', report.sFetch);
  const renderBadge = formatScoreBadge('S_render', report.sRender);

  const gapBadge =
    report.blindnessGap > 15
      ? pc.red(`Crawler Blindness Gap: ΔS = ${report.blindnessGap} pts`)
      : pc.green(`Blindness Gap: ΔS = ${report.blindnessGap} pts`);

  console.log(`  ${fetchBadge}  ${renderBadge}  [ ${gapBadge} ]`);
  if (renderInfo) {
    console.log(pc.gray(`  Mode: Dual-DOM Headless Render [${renderInfo}]`));
  }
  if (comparison) {
    const deltaSign = comparison.sFetchDelta > 0 ? '+' : '';
    const gapSign = comparison.blindnessGapDelta > 0 ? '+' : '';
    console.log(
      pc.gray(
        `  Baseline Diff: S_fetch ${deltaSign}${comparison.sFetchDelta} pts | Blindness Gap ${gapSign}${comparison.blindnessGapDelta} pts (limit: +${comparison.maxGapIncrease} pts)`
      )
    );
  }
  console.log('');

  // Print 7-Pillar Breakdown
  console.log(pc.bold('📊 7-Pillar Diagnostic Breakdown:'));
  console.log('─'.repeat(64));

  for (const [pillar, data] of Object.entries(report.pillars)) {
    const colorFn = data.score >= 80 ? pc.green : data.score >= 60 ? pc.yellow : pc.red;
    const bar = '█'.repeat(Math.floor(data.score / 10)).padEnd(10, '░');
    console.log(
      `  ${pillar.padEnd(20)} [${bar}] ${colorFn(String(data.score).padStart(3))}/100  (${Math.round(data.weight * 100)}% wt)`
    );
  }
  console.log('─'.repeat(64));

  // Print Ghost Elements (Dual-DOM diff)
  if (report.ghostElements && report.ghostElements.length > 0) {
    console.log(pc.bold(pc.magenta(`\n👻 Ghost Elements & Hydration Traps (${report.ghostElements.length} detected):`)));
    console.log(pc.gray('  (Elements visible in browser DOM but missing from raw initial HTML)'));
    for (const ghost of report.ghostElements.slice(0, 10)) {
      const badge =
        ghost.severity === 'critical'
          ? pc.bgRed(pc.white(` ${ghost.category.toUpperCase()} `))
          : pc.bgYellow(pc.black(` ${ghost.category.toUpperCase()} `));
      console.log(`  ${badge} ${pc.bold(ghost.selector)}: "${pc.italic(ghost.text)}"`);
      console.log(`    ${pc.gray('Reason:')} ${ghost.reason}`);
    }
    if (report.ghostElements.length > 10) {
      console.log(pc.gray(`    ... and ${report.ghostElements.length - 10} more ghost elements.`));
    }
  }

  // Print Deductions
  if (report.deductions.length > 0) {
    console.log(pc.bold(pc.yellow(`\n⚠ Detected Deductions & Actionable Fixes (${report.deductions.length}):`)));
    for (const d of report.deductions) {
      const sevColor = d.severity === 'critical' ? pc.red : d.severity === 'high' ? pc.magenta : pc.yellow;
      console.log(`\n  ${sevColor(`[${d.severity.toUpperCase()}]`)} ${pc.bold(d.title)} (-${d.lostPoints} pts)`);
      console.log(`    ${pc.gray('Rule ID:')}  ${d.ruleId}`);
      console.log(`    ${pc.gray('Evidence:')} ${d.evidence}`);
      console.log(`    ${pc.green('Exact Fix:')} ${d.exactFix}`);
    }
  }

  // Hard Gates
  if (report.hardGatesTriggered.length > 0) {
    console.log(pc.bold(pc.red(`\n🛑 Hard Gates Triggered: ${report.hardGatesTriggered.join(', ')}`)));
  }

  const markdownOptions = {
    threshold,
    baseline: comparison,
    renderMode: renderedVia,
    includeCommentMarker: Boolean(options.commentMarker),
    commentKey: options.commentKey,
  };

  // Emit agency executive Markdown with exact code snippets when --format md or --output is used;
  // keep standard GitHub Step Summary / Sticky PR comment format when called without --format.
  const markdown =
    formats.has('md') || Boolean(options.output)
      ? generateExecutiveSingleMarkdownReport(report, markdownOptions)
      : generateGitHubSummaryMarkdown(report, markdownOptions);

  // Export JSON Report if requested
  const jsonOutputPath = resolveExportFilePath(
    options.json,
    formats.has('json'),
    outputDir,
    'agentlens-report.json'
  );
  if (jsonOutputPath) {
    fs.mkdirSync(path.dirname(jsonOutputPath), { recursive: true });
    fs.writeFileSync(jsonOutputPath, JSON.stringify(report, null, 2), 'utf8');
    console.log(pc.green(`\n✔ JSON audit report exported to: ${jsonOutputPath}`));
  }

  // Export Markdown Summary if requested
  const markdownOutputPath = resolveExportFilePath(
    options.markdown,
    formats.has('md'),
    outputDir,
    'agentlens-summary.md'
  );
  if (markdownOutputPath) {
    fs.mkdirSync(path.dirname(markdownOutputPath), { recursive: true });
    fs.writeFileSync(markdownOutputPath, markdown, 'utf8');
    console.log(pc.green(`✔ Markdown summary exported to: ${markdownOutputPath}`));
  }

  // Generate SVG Badge unless --no-badge
  if (options.badge !== false) {
    const svgBadge = generateSvgBadge(report.sFetch);
    const badgePath = path.join(outputDir, 'agentlens-badge.svg');
    fs.mkdirSync(path.dirname(badgePath), { recursive: true });
    fs.writeFileSync(badgePath, svgBadge, 'utf8');
    console.log(pc.gray(`\n✔ Dynamic SVG README badge saved to: ${badgePath}`));
  }

  // SARIF Output
  const sarifOutputPath = resolveExportFilePath(
    options.sarif,
    formats.has('sarif'),
    outputDir,
    'agentlens.sarif'
  );
  if (sarifOutputPath) {
    const sarif = generateSarifReport(report);
    fs.mkdirSync(path.dirname(sarifOutputPath), { recursive: true });
    fs.writeFileSync(sarifOutputPath, JSON.stringify(sarif, null, 2), 'utf8');
    console.log(pc.green(`✔ GitHub Actions SARIF log exported to: ${sarifOutputPath}`));
  }

  // GitHub Step Summary (Issue #6)
  if (writeGitHubStepSummary(markdown)) {
    console.log(pc.green('✔ GitHub Actions Step Summary updated ($GITHUB_STEP_SUMMARY).'));
  }

  // GitHub Workflow Annotations (Issue #6)
  const shouldEmitAnnotations =
    options.githubAnnotations !== false && process.env.GITHUB_ACTIONS === 'true';
  if (shouldEmitAnnotations) {
    const annotations = formatGitHubAnnotations(report, { comparison });
    for (const line of annotations) {
      console.log(line);
    }
  }

  console.log('\n' + '─'.repeat(64));

  // Evaluate CI pass/fail gates
  const failureReasons: string[] = [];
  if (report.sFetch < threshold) {
    failureReasons.push(`S_fetch (${report.sFetch}) is below required threshold (${threshold}).`);
  }
  if (report.hardGatesTriggered.length > 0) {
    failureReasons.push(`Hard gates triggered: ${report.hardGatesTriggered.join(', ')}.`);
  }
  if (comparison?.exceededGapRegression) {
    failureReasons.push(
      `Crawler Blindness Gap increased by +${comparison.blindnessGapDelta} pts (max allowed: +${comparison.maxGapIncrease} pts).`
    );
  }

  const passed = failureReasons.length === 0;

  if (!passed) {
    for (const reason of failureReasons) {
      console.error(pc.red(`✖ CI Audit FAILED: ${reason}`));
    }
    console.error('');
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
  } else {
    console.log(pc.green(`✔ CI Audit PASSED: S_fetch (${report.sFetch}) meets threshold (${threshold}).\n`));
  }

  return {
    report,
    passed,
    comparison,
    markdown,
    failureReasons,
  };
}
