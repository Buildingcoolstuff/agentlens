/**
 * Enterprise Domain Scorecard Aggregator & Agency Markdown/JSON Reporters (batch.ts)
 *
 * Implements Issues #12 & #41: computes domain-level median/average S_fetch,
 * distribution buckets, worst-performing 5 URLs with highest Blindness Gaps,
 * point-loss aggregations, and executive Markdown reports with exact code snippets.
 */

import type { AgentLensReport, Deduction, PillarName } from '@agentlens/schema';
import { formatArtifactLocationUri, generateGitHubSummaryMarkdown, renderAsciiMeter, type GitHubMarkdownOptions } from './github.js';
import type { BatchPageAudit } from './sitemap.js';

export interface DomainDeductionSummary {
  ruleId: string;
  pillar: PillarName;
  severity: Deduction['severity'];
  title: string;
  occurrences: number;
  totalLostPoints: number;
  avgLostPoints: number;
  exactFix: string;
  sampleUrls: string[];
}

export interface WorstPageEntry {
  url: string;
  sFetch: number;
  sRender: number;
  blindnessGap: number;
  hardGatesTriggered: string[];
  topDeductionTitle: string;
  topRuleId: string;
}

export interface BatchScoreDistribution {
  excellent: number; // >= 80
  needsWork: number; // 60 - 79
  critical: number; // < 60
}

export interface BatchSitemapReport {
  sitemapSource: string;
  scannedSitemaps: string[];
  generatedAt: string;
  durationMs: number;
  threshold: number;
  limit: number;
  concurrency: number;
  totalDiscovered: number;
  truncated: boolean;
  auditedCount: number;
  passedCount: number;
  failedGateCount: number;
  fetchErrorCount: number;
  averageSFetch: number;
  medianSFetch: number;
  minSFetch: number;
  maxSFetch: number;
  averageSRender: number;
  averageBlindnessGap: number;
  distribution: BatchScoreDistribution;
  worstUrls: WorstPageEntry[];
  topDeductions: DomainDeductionSummary[];
  pages: BatchPageAudit[];
}

interface RemediationSnippetEntry {
  title: string;
  language: 'txt' | 'tsx' | 'html' | 'json';
  code: string;
}

export const REMEDIATION_CODE_SNIPPETS: Record<string, RemediationSnippetEntry> = {
  ROBOTS_SEARCHBOT_DISALLOW: {
    title: 'Allow AI Search Crawlers in robots.txt',
    language: 'txt',
    code: `User-agent: OAI-SearchBot
Allow: /

User-agent: PerplexityBot
Allow: /

User-agent: Claude-SearchBot
Allow: /`,
  },
  EMPTY_CSR_SHELL: {
    title: 'Server-Render Initial Product & Pricing Content',
    language: 'tsx',
    code: `// Render core specifications & pricing directly inside a Server Component
export default async function ProductPage({ params }: { params: { slug: string } }) {
  const product = await getProductFromDb(params.slug);
  return (
    <main data-agent-section="overview">
      <h1>{product.name}</h1>
      <p>{product.directSummary} Priced at {product.price} {product.currency}.</p>
    </main>
  );
}`,
  },
  NEXTJS_SUSPENSE_TRAP: {
    title: 'Hoist Deferred Suspense Boundaries Out of Initial HTML',
    language: 'tsx',
    code: `// Avoid wrapping canonical specs or pricing inside <Suspense> streaming shells
const product = await fetchProductCriticalData(id);
return (
  <section data-agent-section="pricing">
    <h2>{product.name}</h2>
    <p>{product.price} {product.currency} — {product.availability}</p>
  </section>
);`,
  },
  NO_JSON_LD: {
    title: 'Embed Canonical Schema.org JSON-LD Graph',
    language: 'html',
    code: `<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "@id": "https://example.com/product/#product",
  "name": "Your Product",
  "dateModified": "2026-12-01T00:00:00Z",
  "sameAs": ["https://www.wikidata.org/wiki/Q_YOUR_ID"]
}
</script>`,
  },
  CONFLICTING_JSON_LD_ENTITIES: {
    title: 'Consolidate Duplicate JSON-LD Blocks via @id References',
    language: 'json',
    code: `{
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": "https://example.com/#org", "name": "Brand" },
    { "@type": "Product", "@id": "https://example.com/#product", "brand": { "@id": "https://example.com/#org" } }
  ]
}`,
  },
  MISSING_WIKIDATA_SAMEAS: {
    title: 'Declare Authoritative Wikidata Q-ID via sameAs',
    language: 'json',
    code: `"sameAs": ["https://www.wikidata.org/entity/Q123456"]`,
  },
  MISSING_DATE_MODIFIED: {
    title: 'Publish Explicit Freshness Timestamp (dateModified)',
    language: 'json',
    code: `"dateModified": "2026-12-01T00:00:00Z"`,
  },
  MISSING_NEGATIVE_CONSTRAINTS: {
    title: 'Add Negative Constraint Boundaries (ncs:v1) via facts.config.json',
    language: 'json',
    code: `{
  "schemaVersion": "ncs:v1",
  "constraints": [
    {
      "id": "nc-limit-1",
      "capability": "offline_mode",
      "value": false,
      "modality": "cannot",
      "statement": "No. Does not operate offline without cloud authentication.",
      "reviewBy": "2027-06-01"
    }
  ]
}`,
  },
  MISSING_WEBMCP_OR_CONTINUITY_SCRIPT: {
    title: 'Enable AgentLens Zero-CLS Continuity & W3C WebMCP Hook',
    language: 'html',
    code: `<script src="https://cdn.jsdelivr.net/npm/@agentlens/runtime/dist/continuity.iife.js" defer></script>`,
  },
  MISSING_AGENT_SECTION_MARKERS: {
    title: 'Annotate Machine-Parseable DOM Fact Anchors',
    language: 'html',
    code: `<section data-agent-section="specifications" data-agent-fact="price:$199-USD">
  <h2>Verified Specifications</h2>
</section>`,
  },
};

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return Math.round((left + right) / 2);
}

function escapeMd(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, "'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * Aggregates individual page audits into a domain-level GEO scorecard.
 */
export function aggregateBatchResults(
  sitemapSource: string,
  pages: BatchPageAudit[],
  meta: {
    scannedSitemaps: string[];
    totalDiscovered: number;
    truncated: boolean;
    limit: number;
    concurrency: number;
    threshold: number;
    durationMs: number;
  }
): BatchSitemapReport {
  const succeeded = pages.filter((p): p is BatchPageAudit & { report: AgentLensReport } => Boolean(p.ok && p.report));
  const fetchErrorCount = pages.length - succeeded.length;

  let passedCount = 0;
  let failedGateCount = 0;
  const sFetchValues: number[] = [];
  let sFetchSum = 0;
  let sRenderSum = 0;
  let gapSum = 0;

  const distribution: BatchScoreDistribution = {
    excellent: 0,
    needsWork: 0,
    critical: 0,
  };

  const deductionBuckets = new Map<
    string,
    {
      ruleId: string;
      pillar: PillarName;
      severity: Deduction['severity'];
      title: string;
      occurrences: number;
      totalLostPoints: number;
      exactFix: string;
      sampleUrls: string[];
    }
  >();

  for (const page of succeeded) {
    const { report, url } = page;
    sFetchValues.push(report.sFetch);
    sFetchSum += report.sFetch;
    sRenderSum += report.sRender;
    gapSum += report.blindnessGap;

    if (report.sFetch >= meta.threshold && report.hardGatesTriggered.length === 0) {
      passedCount += 1;
    } else {
      failedGateCount += 1;
    }

    if (report.sFetch >= 80) {
      distribution.excellent += 1;
    } else if (report.sFetch >= 60) {
      distribution.needsWork += 1;
    } else {
      distribution.critical += 1;
    }

    for (const d of report.deductions) {
      const existing = deductionBuckets.get(d.ruleId);
      if (existing) {
        existing.occurrences += 1;
        existing.totalLostPoints += d.lostPoints;
        if (existing.sampleUrls.length < 3 && !existing.sampleUrls.includes(url)) {
          existing.sampleUrls.push(url);
        }
      } else {
        deductionBuckets.set(d.ruleId, {
          ruleId: d.ruleId,
          pillar: d.pillar,
          severity: d.severity,
          title: d.title,
          occurrences: 1,
          totalLostPoints: d.lostPoints,
          exactFix: d.exactFix,
          sampleUrls: [url],
        });
      }
    }
  }

  const auditedCount = succeeded.length;
  const averageSFetch = auditedCount > 0 ? Math.round(sFetchSum / auditedCount) : 0;
  const medianSFetch = computeMedian(sFetchValues);
  const minSFetch = sFetchValues.length > 0 ? Math.min(...sFetchValues) : 0;
  const maxSFetch = sFetchValues.length > 0 ? Math.max(...sFetchValues) : 0;
  const averageSRender = auditedCount > 0 ? Math.round(sRenderSum / auditedCount) : 0;
  const averageBlindnessGap = auditedCount > 0 ? Math.round(gapSum / auditedCount) : 0;

  const worstUrls: WorstPageEntry[] = [...succeeded]
    .sort((a, b) => {
      if (a.report.sFetch !== b.report.sFetch) {
        return a.report.sFetch - b.report.sFetch;
      }
      if (b.report.blindnessGap !== a.report.blindnessGap) {
        return b.report.blindnessGap - a.report.blindnessGap;
      }
      return a.url.localeCompare(b.url);
    })
    .slice(0, 5)
    .map((entry) => {
      const topDeduction = [...entry.report.deductions].sort(
        (x, y) => y.lostPoints - x.lostPoints
      )[0];
      return {
        url: entry.url,
        sFetch: entry.report.sFetch,
        sRender: entry.report.sRender,
        blindnessGap: entry.report.blindnessGap,
        hardGatesTriggered: entry.report.hardGatesTriggered,
        topDeductionTitle: topDeduction?.title ?? '—',
        topRuleId: topDeduction?.ruleId ?? 'NONE',
      };
    });

  const topDeductions: DomainDeductionSummary[] = Array.from(deductionBuckets.values())
    .map((bucket) => ({
      ...bucket,
      avgLostPoints: Math.round(bucket.totalLostPoints / bucket.occurrences),
    }))
    .sort((a, b) => {
      if (b.totalLostPoints !== a.totalLostPoints) {
        return b.totalLostPoints - a.totalLostPoints;
      }
      return b.occurrences - a.occurrences;
    });

  return {
    sitemapSource,
    scannedSitemaps: meta.scannedSitemaps,
    generatedAt: new Date().toISOString(),
    durationMs: meta.durationMs,
    threshold: meta.threshold,
    limit: meta.limit,
    concurrency: meta.concurrency,
    totalDiscovered: meta.totalDiscovered,
    truncated: meta.truncated,
    auditedCount,
    passedCount,
    failedGateCount,
    fetchErrorCount,
    averageSFetch,
    medianSFetch,
    minSFetch,
    maxSFetch,
    averageSRender,
    averageBlindnessGap,
    distribution,
    worstUrls,
    topDeductions,
    pages,
  };
}

function appendRemediationCodeBlocks(lines: string[], ruleIds: string[]): void {
  const matched = ruleIds
    .map((ruleId) => ({ ruleId, snippet: REMEDIATION_CODE_SNIPPETS[ruleId] }))
    .filter((entry): entry is { ruleId: string; snippet: RemediationSnippetEntry } =>
      Boolean(entry.snippet)
    );

  if (matched.length === 0) return;

  lines.push('### 🛠️ Exact Remediation Code Snippets');
  lines.push('');
  for (const { ruleId, snippet } of matched.slice(0, 5)) {
    lines.push(`#### \`${ruleId}\` — ${snippet.title}`);
    lines.push('');
    lines.push(`\`\`\`${snippet.language}`);
    lines.push(snippet.code);
    lines.push('```');
    lines.push('');
  }
}

/**
 * Generates an agency/enterprise Markdown report for a single page audit (Issue #41).
 */
export function generateExecutiveSingleMarkdownReport(
  report: AgentLensReport,
  options?: GitHubMarkdownOptions
): string {
  const baseMarkdown = generateGitHubSummaryMarkdown(report, options);
  const ruleIds = Array.from(new Set(report.deductions.map((d) => d.ruleId)));
  if (ruleIds.length === 0) {
    return baseMarkdown;
  }

  const snippetLines: string[] = [];
  appendRemediationCodeBlocks(snippetLines, ruleIds);
  if (snippetLines.length === 0) {
    return baseMarkdown;
  }

  const marker = '---\n*Generated deterministically by [AgentLens]';
  const insertIdx = baseMarkdown.indexOf(marker);
  if (insertIdx === -1) {
    return `${baseMarkdown}\n\n${snippetLines.join('\n')}`;
  }
  return `${baseMarkdown.slice(0, insertIdx)}${snippetLines.join('\n')}\n${baseMarkdown.slice(insertIdx)}`;
}

/**
 * Generates an executive Markdown domain GEO report across a crawled sitemap (Issues #12 & #41).
 */
export function generateBatchMarkdownReport(summary: BatchSitemapReport): string {
  const lines: string[] = [];
  const overallStatus =
    summary.auditedCount > 0 && summary.failedGateCount === 0 && summary.fetchErrorCount === 0
      ? '✅ **ALL PAGES PASSED**'
      : '⚠️ **ACTION REQUIRED**';

  lines.push(`# 🌐 AgentLens Enterprise Domain GEO Report — ${overallStatus}`);
  lines.push('');
  lines.push(
    `**Sitemap:** \`${formatArtifactLocationUri(summary.sitemapSource)}\` • **Audited:** \`${summary.auditedCount}/${summary.pages.length}\` pages (${summary.totalDiscovered} discovered) • **Threshold:** \`${summary.threshold}/100\` • **Duration:** \`${(summary.durationMs / 1000).toFixed(2)}s\``
  );
  lines.push('');

  lines.push('## 📊 Domain Scorecard Summary');
  lines.push('');
  lines.push('| Metric | Value | Benchmark / Notes |');
  lines.push('| :--- | :---: | :--- |');
  lines.push(
    `| **Median S_fetch** *(Headline)* | \`${summary.medianSFetch}/100\` | Range: \`${summary.minSFetch}\` – \`${summary.maxSFetch}\` |`
  );
  lines.push(
    `| **Average S_fetch** *(AI Crawler View)* | \`${summary.averageSFetch}/100\` | Threshold target: \`≥ ${summary.threshold}\` |`
  );
  lines.push(
    `| **Average S_render** *(Browser View)* | \`${summary.averageSRender}/100\` | Full hydrated DOM score |`
  );
  lines.push(
    `| **Average Blindness Gap (ΔS)** | \`${summary.averageBlindnessGap} pts\` | ${summary.averageBlindnessGap > 15 ? '⚠ High SSR omission across site' : 'Healthy hydration parity'} |`
  );
  lines.push(
    `| **CI Gate Pass Rate** | \`${summary.passedCount}/${summary.auditedCount}\` | ${summary.failedGateCount} below gate, ${summary.fetchErrorCount} fetch error(s) |`
  );
  lines.push('');

  lines.push('## 📈 S_fetch Score Distribution');
  lines.push('');
  const total = Math.max(1, summary.auditedCount);
  const buckets = [
    { label: '🟢 Excellent (80–100)', count: summary.distribution.excellent },
    { label: '🟡 Needs Work (60–79)', count: summary.distribution.needsWork },
    { label: '🔴 Critical (< 60)', count: summary.distribution.critical },
  ];
  lines.push('| Tier | Distribution Bar | Pages | Share |');
  lines.push('| :--- | :---: | :---: | :---: |');
  for (const b of buckets) {
    const pct = Math.round((b.count / total) * 100);
    lines.push(
      `| ${b.label} | <code>${renderAsciiMeter(pct)}</code> | ${b.count} | ${pct}% |`
    );
  }
  lines.push('');

  if (summary.worstUrls.length > 0) {
    lines.push('## 🚨 Worst-Performing 5 URLs (Priority Fix Queue)');
    lines.push('');
    lines.push('| Rank | URL | S_fetch | S_render | Blindness Gap | Primary Deduction |');
    lines.push('| :---: | :--- | :---: | :---: | :---: | :--- |');
    summary.worstUrls.forEach((entry, index) => {
      lines.push(
        `| #${index + 1} | \`${escapeMd(formatArtifactLocationUri(entry.url))}\` | **${entry.sFetch}**/100 | ${entry.sRender}/100 | ${entry.blindnessGap} pts | \`${entry.topRuleId}\`: ${escapeMd(entry.topDeductionTitle)} |`
      );
    });
    lines.push('');
  }

  if (summary.topDeductions.length > 0) {
    lines.push('## 🔧 Domain-Wide Point Loss Breakdown');
    lines.push('');
    lines.push('| Rule ID | Pillar | Severity | Pages Affected | Avg Loss | Total Points Lost |');
    lines.push('| :--- | :--- | :---: | :---: | :---: | :---: |');
    for (const d of summary.topDeductions.slice(0, 12)) {
      lines.push(
        `| \`${d.ruleId}\` | \`${d.pillar}\` | \`${d.severity.toUpperCase()}\` | ${d.occurrences} | -${d.avgLostPoints} pts | **-${d.totalLostPoints} pts** |`
      );
    }
    lines.push('');

    appendRemediationCodeBlocks(
      lines,
      summary.topDeductions.map((d) => d.ruleId)
    );
  }

  lines.push('## 📄 Audited URLs Appendix');
  lines.push('');
  lines.push('| URL | Status | S_fetch | S_render | Gap | Notes |');
  lines.push('| :--- | :---: | :---: | :---: | :---: | :--- |');
  for (const page of summary.pages) {
    const displayUrl = escapeMd(formatArtifactLocationUri(page.url));
    if (!page.ok || !page.report) {
      lines.push(
        `| \`${displayUrl}\` | ❌ ERROR | — | — | — | ${escapeMd(page.error ?? 'Request failed')} |`
      );
      continue;
    }
    const passed =
      page.report.sFetch >= summary.threshold && page.report.hardGatesTriggered.length === 0;
    const statusLabel = passed ? '✅ PASS' : '❌ FAIL';
    const note =
      page.report.hardGatesTriggered.length > 0
        ? `Gates: ${page.report.hardGatesTriggered.join(', ')}`
        : `${page.report.deductions.length} issue(s)`;
    lines.push(
      `| \`${displayUrl}\` | ${statusLabel} | ${page.report.sFetch}/100 | ${page.report.sRender}/100 | ${page.report.blindnessGap} pts | ${escapeMd(note)} |`
    );
  }
  lines.push('');

  lines.push('---');
  lines.push(
    '*Generated deterministically by [AgentLens](https://github.com/Buildingcoolstuff/agentlens) — 100% local & zero LLM token cost.*'
  );

  return lines.join('\n');
}
