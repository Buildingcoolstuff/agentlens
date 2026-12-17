/**
 * GitHub Actions Step Summary, Workflow Annotations & Sticky PR Diff Generator (github.ts)
 *
 * Powers Issue #6 (GITHUB_STEP_SUMMARY ASCII meters & annotations) and
 * Issue #34 (Official AgentLens GitHub Action sticky PR diff comments).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentLensReport, Deduction, PillarName } from '@agentlens/schema';

export const STICKY_PR_COMMENT_MARKER = '<!-- agentlens-pr-comment -->';

export interface BaselineComparison {
  baselineUrl: string;
  baselineSFetch: number;
  baselineSRender: number;
  baselineBlindnessGap: number;
  sFetchDelta: number;
  sRenderDelta: number;
  blindnessGapDelta: number;
  maxGapIncrease: number;
  exceededGapRegression: boolean;
}

export interface GitHubMarkdownOptions {
  threshold?: number;
  baseline?: BaselineComparison;
  renderMode?: string | null;
  includeCommentMarker?: boolean;
  commentKey?: string;
}

const PILLAR_LABELS: Record<PillarName, string> = {
  robots: '1. Robots Access',
  renderParity: '2. Render Parity',
  quotability: '3. Quotability & Noise',
  jsonld: '4. JSON-LD Graph',
  entityFreshness: '5. Entity Freshness',
  negativeBoundaries: '6. Negative Boundaries',
  continuity: '7. Continuity & WebMCP',
};

/**
 * Compares the current audit report against a baseline report from the base branch.
 * Flags a regression if the Crawler Blindness Gap increased by more than maxGapIncrease points.
 */
export function compareWithBaseline(
  report: AgentLensReport,
  baseline: AgentLensReport,
  maxGapIncrease = 10
): BaselineComparison {
  const sFetchDelta = report.sFetch - baseline.sFetch;
  const sRenderDelta = report.sRender - baseline.sRender;
  const blindnessGapDelta = report.blindnessGap - baseline.blindnessGap;

  return {
    baselineUrl: baseline.targetUrl,
    baselineSFetch: baseline.sFetch,
    baselineSRender: baseline.sRender,
    baselineBlindnessGap: baseline.blindnessGap,
    sFetchDelta,
    sRenderDelta,
    blindnessGapDelta,
    maxGapIncrease,
    exceededGapRegression: blindnessGapDelta > maxGapIncrease,
  };
}

/**
 * Converts file:// URLs inside the workspace into clean POSIX relative paths
 * for SARIF and GitHub Actions workflow annotations.
 */
export function formatArtifactLocationUri(targetUrl: string, cwd = process.cwd()): string {
  if (!targetUrl.startsWith('file://')) {
    return targetUrl;
  }

  try {
    const fsPath = fileURLToPath(targetUrl);
    const rel = path.relative(cwd, fsPath).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel;
    }
    return fsPath.replace(/\\/g, '/');
  } catch {
    return targetUrl;
  }
}

export function escapeWorkflowCommandData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function escapeWorkflowCommandProperty(value: string): string {
  return escapeWorkflowCommandData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function mapSeverityToAnnotationLevel(sev: Deduction['severity']): 'error' | 'warning' | 'notice' {
  switch (sev) {
    case 'critical':
    case 'high':
      return 'error';
    case 'medium':
      return 'warning';
    case 'low':
    case 'info':
    default:
      return 'notice';
  }
}

/**
 * Formats AgentLens deductions and regression gates as GitHub Actions workflow annotations.
 */
export function formatGitHubAnnotations(
  report: AgentLensReport,
  options?: { comparison?: BaselineComparison; cwd?: string }
): string[] {
  const cwd = options?.cwd ?? process.cwd();
  const isLocalFile = report.targetUrl.startsWith('file://');
  const relativeFile = isLocalFile ? formatArtifactLocationUri(report.targetUrl, cwd) : undefined;
  const annotations: string[] = [];

  for (const d of report.deductions) {
    const level = mapSeverityToAnnotationLevel(d.severity);
    const props = [`title=${escapeWorkflowCommandProperty(`${d.ruleId}: ${d.title}`)}`];
    if (relativeFile && !path.isAbsolute(relativeFile) && !relativeFile.startsWith('file://')) {
      props.unshift(`file=${escapeWorkflowCommandProperty(relativeFile)}`);
    }
    const body = `[Pillar: ${d.pillar}] (-${d.lostPoints} pts) ${d.evidence} Fix: ${d.exactFix}`;
    annotations.push(`::${level} ${props.join(',')}::${escapeWorkflowCommandData(body)}`);
  }

  const comparison = options?.comparison;
  if (comparison?.exceededGapRegression) {
    const props = [`title=${escapeWorkflowCommandProperty('GEO Blindness Gap Regression')}`];
    if (relativeFile && !path.isAbsolute(relativeFile) && !relativeFile.startsWith('file://')) {
      props.unshift(`file=${escapeWorkflowCommandProperty(relativeFile)}`);
    }
    const msg = `Crawler Blindness Gap increased by +${comparison.blindnessGapDelta} pts (${comparison.baselineBlindnessGap} -> ${report.blindnessGap} pts), exceeding allowed +${comparison.maxGapIncrease} pts limit.`;
    annotations.push(`::error ${props.join(',')}::${escapeWorkflowCommandData(msg)}`);
  }

  return annotations;
}

/**
 * Renders a monospace ASCII bar meter (0-100) for Markdown tables.
 */
export function renderAsciiMeter(score: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

function formatScoreDelta(delta: number, lowerIsBetter = false): string {
  if (delta === 0) return '0 pts (—)';
  const sign = delta > 0 ? '+' : '';
  const isGood = lowerIsBetter ? delta < 0 : delta > 0;
  const icon = isGood ? '🟢' : '🔴';
  return `${sign}${delta} pts ${icon}`;
}

function getCommentMarker(commentKey?: string): string {
  if (!commentKey) {
    return STICKY_PR_COMMENT_MARKER;
  }
  const safeKey = commentKey.replace(/[^a-zA-Z0-9._:/-]/g, '-').replace(/-{2,}/g, '-');
  return `<!-- agentlens-pr-comment:${safeKey} -->`;
}

function escapeMarkdownText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * Generates rich GitHub Flavored Markdown suitable for GITHUB_STEP_SUMMARY
 * and Sticky PR diff comments.
 */
export function generateGitHubSummaryMarkdown(
  report: AgentLensReport,
  options?: GitHubMarkdownOptions
): string {
  const threshold = options?.threshold ?? 80;
  const baseline = options?.baseline;
  const hardGateFailed = report.hardGatesTriggered.length > 0;
  const gapRegressed = baseline?.exceededGapRegression ?? false;
  const passed = report.sFetch >= threshold && !hardGateFailed && !gapRegressed;

  const lines: string[] = [];

  if (options?.includeCommentMarker) {
    lines.push(getCommentMarker(options.commentKey));
    lines.push('');
  }

  const statusBadge = passed ? '✅ **PASSED**' : '❌ **FAILED**';
  const modeLabel = options?.renderMode
    ? `Dual-DOM Headless Render (\`${options.renderMode}\`)`
    : 'Static HTML Fetch';

  lines.push(`## 🔍 AgentLens GEO & AI Readiness Audit — ${statusBadge}`);
  lines.push('');
  lines.push(
    `**Target:** \`${formatArtifactLocationUri(report.targetUrl)}\` • **Mode:** ${modeLabel} • **Threshold:** \`${threshold}/100\``
  );
  lines.push('');

  if (baseline) {
    lines.push('### 📈 PR vs. Baseline Score Comparison');
    lines.push('');
    lines.push('| Metric | Baseline | Current PR | Delta |');
    lines.push('| :--- | :---: | :---: | :---: |');
    lines.push(
      `| **S_fetch** *(AI Crawler View)* | \`${baseline.baselineSFetch}/100\` | \`${report.sFetch}/100\` | ${formatScoreDelta(baseline.sFetchDelta)} |`
    );
    lines.push(
      `| **S_render** *(Browser View)* | \`${baseline.baselineSRender}/100\` | \`${report.sRender}/100\` | ${formatScoreDelta(baseline.sRenderDelta)} |`
    );
    lines.push(
      `| **Blindness Gap (ΔS)** | \`${baseline.baselineBlindnessGap} pts\` | \`${report.blindnessGap} pts\` | ${formatScoreDelta(baseline.blindnessGapDelta, true)} |`
    );
    lines.push('');
  } else {
    lines.push('| Metric | Score | Notes |');
    lines.push('| :--- | :---: | :--- |');
    lines.push(
      `| **S_fetch** *(AI Crawler View)* | \`${report.sFetch}/100\` | ${report.sFetch >= threshold ? `Meets threshold (\`≥ ${threshold}\`)` : `Below threshold (\`≥ ${threshold}\`)`} |`
    );
    lines.push(
      `| **S_render** *(Browser View)* | \`${report.sRender}/100\` | Full JS-evaluated browser readiness |`
    );
    lines.push(
      `| **Crawler Blindness Gap (ΔS)** | \`${report.blindnessGap} pts\` | ${report.blindnessGap > 15 ? '⚠ High SSR omission gap' : 'Low hydration discrepancy'} |`
    );
    lines.push('');
  }

  if (hardGateFailed || gapRegressed) {
    lines.push('> [!CAUTION]');
    if (hardGateFailed) {
      lines.push(`> **Hard Gates Triggered:** \`${report.hardGatesTriggered.join('`, `')}\``);
    }
    if (gapRegressed && baseline) {
      lines.push(
        `> **Blindness Gap Regression:** Increased by \`+${baseline.blindnessGapDelta} pts\` (max allowed: \`+${baseline.maxGapIncrease} pts\`).`
      );
    }
    lines.push('');
  }

  lines.push('### 📊 7-Pillar Diagnostic Breakdown');
  lines.push('');
  lines.push('| Pillar | Meter | Score | Weight | Findings |');
  lines.push('| :--- | :---: | :---: | :---: | :---: |');

  for (const [key, breakdown] of Object.entries(report.pillars) as Array<
    [PillarName, AgentLensReport['pillars'][PillarName] | undefined]
  >) {
    if (!breakdown) continue;
    const label = PILLAR_LABELS[key] ?? key;
    const meter = `<code>${renderAsciiMeter(breakdown.score)}</code>`;
    const icon = breakdown.score >= 80 ? '🟢' : breakdown.score >= 60 ? '🟡' : '🔴';
    const findingsCount = breakdown.deductions.length;
    lines.push(
      `| ${label} | ${meter} | ${icon} **${breakdown.score}**/100 | ${Math.round(breakdown.weight * 100)}% | ${findingsCount === 0 ? '✓ Clean' : `${findingsCount} issue(s)`} |`
    );
  }
  lines.push('');

  if (report.ghostElements.length > 0) {
    lines.push(
      `<details>\n<summary>👻 <strong>Ghost Elements & Hydration Traps (${report.ghostElements.length} detected)</strong></summary>\n`
    );
    lines.push('Elements visible in the hydrated browser DOM but missing or hidden from raw initial HTML:\n');
    lines.push('| Category | Severity | Selector | Captured Snippet |');
    lines.push('| :--- | :---: | :--- | :--- |');
    for (const ghost of report.ghostElements.slice(0, 15)) {
      lines.push(
        `| \`${ghost.category}\` | \`${ghost.severity.toUpperCase()}\` | \`${escapeMarkdownText(ghost.selector)}\` | ${escapeMarkdownText(ghost.text.slice(0, 90))} |`
      );
    }
    if (report.ghostElements.length > 15) {
      lines.push(`\n*...and ${report.ghostElements.length - 15} additional ghost elements.*`);
    }
    lines.push('');
    lines.push(
      '**Remediation:** Hoist critical prices, specs, and interactive facts out of client `useEffect`/deferred `<Suspense>` boundaries into initial server-rendered HTML.'
    );
    lines.push('\n</details>\n');
  }

  // Negative Constraint Boundaries breakdown
  const hasMissingNcsDeduction = report.deductions.some(
    (d) => d.ruleId === 'MISSING_NEGATIVE_CONSTRAINTS'
  );
  if (report.ncsSummary || hasMissingNcsDeduction) {
    const ncsBadge = report.ncsSummary
      ? report.ncsSummary.hasExpiredConstraints
        ? `🛑 ${report.ncsSummary.expiredConstraints.length} Expired`
        : `✅ ${report.ncsSummary.activeConstraints} Active`
      : '⚠ Not Configured';
    lines.push(
      `<details>\n<summary>🛡️ <strong>Negative Constraint Boundaries (ncs:v1) — ${ncsBadge}</strong></summary>\n`
    );
    if (report.ncsSummary) {
      lines.push(`- **Total Constraints:** ${report.ncsSummary.totalConstraints}`);
      lines.push(`- **Active Constraints:** ${report.ncsSummary.activeConstraints}`);
      lines.push(`- **Review Status:** \`${report.ncsSummary.reviewStatus}\``);
      if (report.ncsSummary.expiredConstraints.length > 0) {
        lines.push(
          `- **Expired Constraint IDs:** \`${report.ncsSummary.expiredConstraints.join('`, `')}\` — update \`reviewBy\` dates in \`facts.config.json\`.`
        );
      }
    } else {
      lines.push('No `facts.config.json` or inline `ncs:v1` boundaries detected. Add explicit negative constraints to prevent LLM feature hallucinations:\n');
      lines.push('```bash');
      lines.push('npx agentlens init --yes --name "YourBrand" --domain "https://example.com"');
      lines.push('npx agentlens compile');
      lines.push('```');
    }
    lines.push('\n</details>\n');
  }

  if (report.deductions.length > 0) {
    lines.push(
      `<details${passed ? '' : ' open'}>\n<summary>🔧 <strong>Actionable Deductions & Exact Fixes (${report.deductions.length})</strong></summary>\n`
    );
    for (const d of report.deductions) {
      lines.push(`- **[${d.severity.toUpperCase()}] ${escapeMarkdownText(d.title)}** (\`-${d.lostPoints} pts\` • \`${d.ruleId}\`)`);
      lines.push(`  - **Evidence:** ${escapeMarkdownText(d.evidence)}`);
      lines.push(`  - **Exact Fix:** ${escapeMarkdownText(d.exactFix)}`);
    }
    lines.push('\n</details>\n');
  }

  lines.push('---');
  lines.push(
    '*Generated deterministically by [AgentLens](https://github.com/Buildingcoolstuff/agentlens) — 100% local & zero LLM token cost.*'
  );

  return lines.join('\n');
}

/**
 * Appends markdown to GitHub Actions Step Summary when GITHUB_STEP_SUMMARY is set.
 */
export function writeGitHubStepSummary(
  markdown: string,
  summaryFilePath: string | undefined = process.env.GITHUB_STEP_SUMMARY
): boolean {
  if (!summaryFilePath || summaryFilePath.trim().length === 0) {
    return false;
  }

  fs.mkdirSync(path.dirname(summaryFilePath), { recursive: true });
  fs.appendFileSync(summaryFilePath, `${markdown.trimEnd()}\n\n`, 'utf8');
  return true;
}
