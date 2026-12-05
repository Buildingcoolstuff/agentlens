import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pc from 'picocolors';
import { auditAndScore } from '@agentlens/core';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';
import { generateSarifReport } from '../sarif.js';
import { generateSvgBadge } from '../badge.js';
import { renderHydratedDom } from '../render.js';
import {
  compareWithBaseline,
  formatGitHubAnnotations,
  generateGitHubSummaryMarkdown,
  writeGitHubStepSummary,
  type BaselineComparison,
} from '../github.js';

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
}

export interface AuditCommandResult {
  report: AgentLensReport;
  passed: boolean;
  comparison?: BaselineComparison;
  markdown: string;
  failureReasons: string[];
}

function resolveOutputPath(flagValue: boolean | string | undefined, defaultFileName: string): string | null {
  if (!flagValue) return null;
  const target = typeof flagValue === 'string' ? flagValue : defaultFileName;
  return path.resolve(process.cwd(), target);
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

export async function auditCommand(
  urlOrPath: string,
  options: AuditCommandOptions
): Promise<AuditCommandResult> {
  const parsedThreshold = options.threshold !== undefined ? parseInt(options.threshold, 10) : 80;
  const threshold = Number.isNaN(parsedThreshold) ? 80 : parsedThreshold;

  const parsedMaxGap =
    options.maxGapIncrease !== undefined ? Number(options.maxGapIncrease) : 10;
  const maxGapIncrease = Number.isNaN(parsedMaxGap) ? 10 : parsedMaxGap;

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
      process.exit(1);
    }
  } else {
    // Remote HTTP / HTTPS URL
    try {
      const res = await fetch(urlOrPath, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-AuditBot/1.0; +https://agentlens.dev)',
          'Cache-Control': 'no-cache, no-store',
        },
      });

      if (!res.ok) {
        console.error(pc.red(`✖ Failed to fetch URL: HTTP ${res.status} ${res.statusText}`));
        process.exit(1);
      }

      rawHtml = await res.text();
    } catch (err) {
      console.error(pc.red(`✖ Network fetch error: ${String(err)}`));
      process.exit(1);
    }

    // Fetch robots.txt
    try {
      const urlObj = new URL(urlOrPath);
      const robotsRes = await fetch(`${urlObj.origin}/robots.txt`, {
        headers: { 'User-Agent': 'AgentLens-AuditBot/1.0' },
      });
      if (robotsRes.ok) {
        robotsTxt = await robotsRes.text();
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

  // Load facts.config.json next to local HTML file first, then project root
  let ncsConfig: FactsConfig['ncs'] | undefined;
  const candidateConfigs = isLocalFile
    ? [path.join(path.dirname(localFilePath), 'facts.config.json'), path.join(process.cwd(), 'facts.config.json')]
    : [path.join(process.cwd(), 'facts.config.json')];

  for (const configPath of candidateConfigs) {
    if (fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
      try {
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FactsConfig;
        if (cfg.ncs) {
          ncsConfig = cfg.ncs;
          console.log(pc.gray(`  Loaded NCS boundaries from: ${path.relative(process.cwd(), configPath) || 'facts.config.json'}`));
          break;
        }
      } catch {
        // ignore invalid config
      }
    }
  }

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
  const fetchBadge =
    report.sFetch >= 80
      ? pc.bgGreen(pc.black(` S_fetch: ${report.sFetch}/100 `))
      : report.sFetch >= 60
        ? pc.bgYellow(pc.black(` S_fetch: ${report.sFetch}/100 `))
        : pc.bgRed(pc.white(` S_fetch: ${report.sFetch}/100 `));

  const renderBadge =
    report.sRender >= 80
      ? pc.bgGreen(pc.black(` S_render: ${report.sRender}/100 `))
      : report.sRender >= 60
        ? pc.bgYellow(pc.black(` S_render: ${report.sRender}/100 `))
        : pc.bgRed(pc.white(` S_render: ${report.sRender}/100 `));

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

  // Build GitHub Flavored Markdown Summary (used for --markdown and GITHUB_STEP_SUMMARY)
  const markdown = generateGitHubSummaryMarkdown(report, {
    threshold,
    baseline: comparison,
    renderMode: renderedVia,
    includeCommentMarker: Boolean(options.commentMarker),
    commentKey: options.commentKey,
  });

  // Export JSON Report if requested
  const jsonOutputPath = resolveOutputPath(options.json, 'agentlens-report.json');
  if (jsonOutputPath) {
    fs.mkdirSync(path.dirname(jsonOutputPath), { recursive: true });
    fs.writeFileSync(jsonOutputPath, JSON.stringify(report, null, 2), 'utf8');
    console.log(pc.green(`\n✔ JSON audit report exported to: ${jsonOutputPath}`));
  }

  // Export Markdown Summary if requested
  const markdownOutputPath = resolveOutputPath(options.markdown, 'agentlens-summary.md');
  if (markdownOutputPath) {
    fs.mkdirSync(path.dirname(markdownOutputPath), { recursive: true });
    fs.writeFileSync(markdownOutputPath, markdown, 'utf8');
    console.log(pc.green(`✔ Markdown summary exported to: ${markdownOutputPath}`));
  }

  // Generate SVG Badge unless --no-badge
  if (options.badge !== false) {
    const svgBadge = generateSvgBadge(report.sFetch);
    fs.writeFileSync(path.join(process.cwd(), 'agentlens-badge.svg'), svgBadge, 'utf8');
    console.log(pc.gray(`\n✔ Dynamic SVG README badge saved to: agentlens-badge.svg`));
  }

  // SARIF Output
  const sarifOutputPath = resolveOutputPath(options.sarif, 'agentlens.sarif');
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
