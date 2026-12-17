import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentLensReport } from '@agentlens/schema';
import {
  compareWithBaseline,
  formatArtifactLocationUri,
  formatGitHubAnnotations,
  generateGitHubSummaryMarkdown,
  renderAsciiMeter,
  STICKY_PR_COMMENT_MARKER,
  writeGitHubStepSummary,
} from '../src/github.js';
import { generateSarifReport } from '../src/sarif.js';
import { auditCommand } from '../src/commands/audit.js';
import {
  buildCliArgs,
  extractActionOutputs,
  resolveAuditTarget,
  resolveCliInvocation,
  writeActionOutputs,
} from '../../../.github/actions/agentlens-action/run.mjs';
import {
  findStickyComment,
  upsertStickyPrComment,
} from '../../../.github/actions/agentlens-action/comment.mjs';

function makeSampleReport(overrides: Partial<AgentLensReport> = {}): AgentLensReport {
  return {
    targetUrl: 'https://example.com',
    auditedAt: '2026-12-05T00:00:00Z',
    durationMs: 25,
    sFetch: 85,
    sRender: 90,
    blindnessGap: 5,
    status: 'pass',
    hardGatesTriggered: [],
    pillars: {
      robots: { score: 100, weight: 0.15, deductions: [], passedChecks: ['Allowed'] },
      renderParity: { score: 85, weight: 0.25, deductions: [], passedChecks: [] },
      quotability: { score: 80, weight: 0.15, deductions: [], passedChecks: [] },
      jsonld: { score: 90, weight: 0.15, deductions: [], passedChecks: [] },
      entityFreshness: { score: 75, weight: 0.1, deductions: [], passedChecks: [] },
      negativeBoundaries: { score: 100, weight: 0.1, deductions: [], passedChecks: [] },
      continuity: { score: 70, weight: 0.1, deductions: [], passedChecks: [] },
    },
    ghostElements: [],
    deductions: [],
    ...overrides,
  };
}

describe('agentlens CLI — GitHub Step Summary, Annotations & Baseline Diff (Issue #6)', () => {
  it('renders monospace ASCII meters accurately across boundary scores', () => {
    expect(renderAsciiMeter(100)).toBe('██████████');
    expect(renderAsciiMeter(0)).toBe('░░░░░░░░░░');
    expect(renderAsciiMeter(70)).toBe('███████░░░');
    expect(renderAsciiMeter(150)).toBe('██████████');
    expect(renderAsciiMeter(-10)).toBe('░░░░░░░░░░');
  });

  it('compares baseline and flags blindnessGap increases > 10 points', () => {
    const base = makeSampleReport({ sFetch: 88, sRender: 92, blindnessGap: 4 });
    const regressed = makeSampleReport({ sFetch: 74, sRender: 92, blindnessGap: 18 });
    const acceptable = makeSampleReport({ sFetch: 82, sRender: 92, blindnessGap: 14 });

    const badDiff = compareWithBaseline(regressed, base, 10);
    expect(badDiff.sFetchDelta).toBe(-14);
    expect(badDiff.blindnessGapDelta).toBe(14);
    expect(badDiff.exceededGapRegression).toBe(true);

    const okDiff = compareWithBaseline(acceptable, base, 10);
    expect(okDiff.blindnessGapDelta).toBe(10);
    expect(okDiff.exceededGapRegression).toBe(false);
  });

  it('formats workflow annotations with proper escaping and baseline regression error', () => {
    const tmpDir = process.cwd();
    const localTarget = `file://${path.join(tmpDir, 'examples', 'garuda-storefront', 'index.html').replace(/\\/g, '/')}`;
    const base = makeSampleReport({ targetUrl: localTarget, blindnessGap: 2 });
    const current = makeSampleReport({
      targetUrl: localTarget,
      blindnessGap: 18,
      deductions: [
        {
          ruleId: 'NEXTJS_SUSPENSE_TRAP',
          pillar: 'renderParity',
          severity: 'critical',
          lostPoints: 30,
          title: 'Streaming Trap: Price Hidden',
          evidence: '100% trapped\nnext line',
          exactFix: 'Hoist price, remove Suspense.',
        },
        {
          ruleId: 'HIGH_MARKETING_PUFFERY_NOISE',
          pillar: 'quotability',
          severity: 'medium',
          lostPoints: 20,
          title: 'High Puffery',
          evidence: 'Buzzwords',
          exactFix: 'Use specs.',
        },
      ],
    });

    const comparison = compareWithBaseline(current, base, 10);
    const lines = formatGitHubAnnotations(current, { comparison, cwd: tmpDir });

    expect(lines.length).toBe(3);
    expect(lines[0]).toContain('::error file=examples/garuda-storefront/index.html,');
    expect(lines[0]).toContain('%25');
    expect(lines[0]).toContain('%0A');
    expect(lines[1]).toContain('::warning file=examples/garuda-storefront/index.html,');
    expect(lines[2]).toContain('GEO Blindness Gap Regression');
    expect(lines[2]).toContain('+16 pts');

    const sarif = generateSarifReport(current, { cwd: tmpDir });
    expect(sarif.runs[0]?.results[0]?.locations?.[0]?.physicalLocation.artifactLocation.uri).toBe(
      'examples/garuda-storefront/index.html'
    );
  });

  it('generates rich GitHub Markdown with sticky marker, 7 pillars, ghosts, NCS and writes GITHUB_STEP_SUMMARY', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-gh-md-'));
    const summaryFile = path.join(tmpDir, 'step-summary.md');

    const base = makeSampleReport({ sFetch: 85, sRender: 90, blindnessGap: 5 });
    const current = makeSampleReport({
      sFetch: 68,
      sRender: 90,
      blindnessGap: 22,
      ghostElements: [
        {
          selector: '#ghost-price',
          text: '$249.00',
          category: 'price',
          severity: 'high',
          reason: 'Client-only price injection',
        },
      ],
      deductions: [
        {
          ruleId: 'MISSING_NEGATIVE_CONSTRAINTS',
          pillar: 'negativeBoundaries',
          severity: 'medium',
          lostPoints: 30,
          title: 'Missing Negative Constraint Schema',
          evidence: 'No ncs:v1 markers',
          exactFix: 'Add facts.config.json',
        },
      ],
    });

    const comparison = compareWithBaseline(current, base, 10);
    const md = generateGitHubSummaryMarkdown(current, {
      threshold: 80,
      baseline: comparison,
      renderMode: 'chrome',
      includeCommentMarker: true,
    });

    expect(md).toContain(STICKY_PR_COMMENT_MARKER);
    expect(md).toContain('❌ **FAILED**');
    expect(md).toContain('PR vs. Baseline Score Comparison');
    expect(md).toContain('7-Pillar Diagnostic Breakdown');
    expect(md).toContain('1. Robots Access');
    expect(md).toContain('<code>██████████</code>');
    expect(md).toContain('Ghost Elements & Hydration Traps (1 detected)');
    expect(md).toContain('Negative Constraint Boundaries (ncs:v1)');
    expect(md).toContain('Blindness Gap Regression');

    expect(writeGitHubStepSummary(md, summaryFile)).toBe(true);
    expect(fs.readFileSync(summaryFile, 'utf8')).toContain(STICKY_PR_COMMENT_MARKER);
    expect(writeGitHubStepSummary(md, '')).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exports JSON, Markdown, GITHUB_STEP_SUMMARY, and enforces max-gap-increase regression gate in auditCommand', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-audit-gh-'));
    const prevCwd = process.cwd();
    const prevSummaryEnv = process.env.GITHUB_STEP_SUMMARY;

    const baselineHtml = path.join(tmpDir, 'base.html');
    const prHtml = path.join(tmpDir, 'pr.html');
    const summaryFile = path.join(tmpDir, 'github-summary.md');
    const baselineJson = path.join(tmpDir, 'base-report.json');
    const prJson = path.join(tmpDir, 'pr-report.json');
    const prMd = path.join(tmpDir, 'pr-summary.md');

    const richHtml = `<!DOCTYPE html>
<html>
  <head>
    <title>TestProduct Specs</title>
    <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Product","name":"TestProduct","dateModified":"2026-10-01T00:00:00Z","sameAs":["https://www.wikidata.org/entity/Q1"]}
    </script>
  </head>
  <body>
    <main data-agent-section="main">
      <h1>TestProduct</h1>
      <p>TestProduct is a deterministic sensor calibrated to 0.01mm tolerance with 99.9% precision, priced at $199 USD, weighing 120g, operating across 50km telemetry links for industrial laboratory engineers.</p>
      <div hidden id="S:late-price">$199</div>
    </main>
  </body>
</html>`;

    fs.writeFileSync(baselineHtml, richHtml.replace('<div hidden id="S:late-price">$199</div>', ''), 'utf8');
    fs.writeFileSync(prHtml, richHtml, 'utf8');
    process.env.GITHUB_STEP_SUMMARY = summaryFile;
    process.chdir(tmpDir);

    try {
      const baseRes = await auditCommand(baselineHtml, {
        threshold: '0',
        badge: false,
        json: baselineJson,
        exitOnFail: false,
      });
      expect(baseRes.passed).toBe(true);
      expect(fs.existsSync(baselineJson)).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'agentlens-badge.svg'))).toBe(false);

      // PR introduces Suspense trap that shifts blindness gap substantially, test gap gate failure with threshold 0
      const prRes = await auditCommand(prHtml, {
        threshold: '0',
        badge: false,
        baseline: baselineJson,
        maxGapIncrease: '2',
        json: prJson,
        markdown: prMd,
        commentMarker: true,
        exitOnFail: false,
      });

      expect(prRes.comparison).toBeDefined();
      expect(prRes.comparison!.blindnessGapDelta).toBeGreaterThan(2);
      expect(prRes.passed).toBe(false);
      expect(prRes.failureReasons.some((r) => r.includes('Blindness Gap'))).toBe(true);
      expect(fs.existsSync(prJson)).toBe(true);
      expect(fs.existsSync(prMd)).toBe(true);
      expect(fs.existsSync(summaryFile)).toBe(true);
      expect(fs.readFileSync(summaryFile, 'utf8')).toContain(STICKY_PR_COMMENT_MARKER);
    } finally {
      process.chdir(prevCwd);
      if (prevSummaryEnv === undefined) {
        delete process.env.GITHUB_STEP_SUMMARY;
      } else {
        process.env.GITHUB_STEP_SUMMARY = prevSummaryEnv;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('agentlens GitHub Action Helpers (Issue #34)', () => {
  it('validates target inputs and resolves CLI invocation deterministically', () => {
    expect(resolveAuditTarget({ file: './dist/index.html', url: '' })).toEqual({
      target: './dist/index.html',
      isFile: true,
    });
    expect(resolveAuditTarget({ file: '', url: 'https://example.com' })).toEqual({
      target: 'https://example.com',
      isFile: false,
    });
    expect(() => resolveAuditTarget({ file: '', url: '' })).toThrow(/requires either "url" or "file"/);

    const workspaceInvocation = resolveCliInvocation({ cwd: process.cwd() });
    expect(workspaceInvocation.source).toBe('workspace-bin');

    const fallbackInvocation = resolveCliInvocation({
      cwd: os.tmpdir(),
      actionDir: os.tmpdir(),
      version: '1.2.3',
      platform: 'linux',
      existsSync: () => false,
    });
    expect(fallbackInvocation).toEqual({
      command: 'npx',
      baseArgs: ['--yes', 'agentlens@1.2.3'],
      source: 'npx',
    });
  });

  it('builds CLI args, extracts outputs, and writes GITHUB_OUTPUT cleanly', () => {
    const args = buildCliArgs({
      target: 'https://staging.example.com',
      threshold: '85',
      maxGapIncrease: '8',
      render: true,
      sarif: true,
      badge: false,
      sarifPath: '/tmp/agentlens.sarif',
      reportPath: '/tmp/report.json',
      markdownPath: '/tmp/summary.md',
      baselinePath: '/tmp/baseline.json',
      commentKey: 'staging',
    });

    expect(args).toContain('--render');
    expect(args).toContain('--no-badge');
    expect(args).toContain('--comment-marker');
    expect(args).toContain('--comment-key');
    expect(args).toContain('staging');
    expect(args).toContain('--baseline');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-action-out-'));
    const outputFile = path.join(tmpDir, 'github_output');
    const reportPath = path.join(tmpDir, 'report.json');
    fs.writeFileSync(reportPath, '{}', 'utf8');

    const outputs = extractActionOutputs({
      report: { sFetch: 78, sRender: 91, blindnessGap: 13 },
      baselineReport: { sFetch: 85, sRender: 90, blindnessGap: 5 },
      exitCode: 1,
      sarifPath: '',
      reportPath,
      markdownPath: '',
    });

    expect(outputs['s-fetch']).toBe('78');
    expect(outputs['s-render']).toBe('91');
    expect(outputs['blindness-gap']).toBe('13');
    expect(outputs['baseline-s-fetch']).toBe('85');
    expect(outputs['gap-delta']).toBe('8');
    expect(outputs.status).toBe('fail');
    expect(outputs['exit-code']).toBe('1');

    expect(writeActionOutputs(outputs, outputFile)).toBe(true);
    const written = fs.readFileSync(outputFile, 'utf8');
    expect(written).toContain('s-fetch=78');
    expect(written).toContain('gap-delta=8');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates and updates sticky PR comments cleanly without duplicating comments', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-comment-'));
    const mdPath = path.join(tmpDir, 'summary.md');
    fs.writeFileSync(mdPath, `${STICKY_PR_COMMENT_MARKER}\n\n## Audit Report`, 'utf8');

    const commentsStore: Array<{ id: number; body: string }> = [];
    const mockGithub = {
      paginate: async (_fn: unknown, _params: unknown) => commentsStore,
      rest: {
        issues: {
          listComments: async () => ({ data: commentsStore }),
          createComment: async ({ body }: { body: string }) => {
            const c = { id: 101, body };
            commentsStore.push(c);
            return { data: c };
          },
          updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
            const target = commentsStore.find((c) => c.id === comment_id);
            if (target) target.body = body;
            return { data: target };
          },
        },
      },
    };
    const mockContext = {
      repo: { owner: 'Buildingcoolstuff', repo: 'agentlens' },
      payload: { pull_request: { number: 46 } },
      issue: { number: 46 },
    };

    const first = await upsertStickyPrComment({
      github: mockGithub,
      context: mockContext,
      core: { info: () => {}, warning: () => {} },
      markdownPath: mdPath,
    });
    expect(first).toEqual({ action: 'created', commentId: 101 });
    expect(commentsStore.length).toBe(1);

    fs.writeFileSync(mdPath, `${STICKY_PR_COMMENT_MARKER}\n\n## Updated Report`, 'utf8');
    const second = await upsertStickyPrComment({
      github: mockGithub,
      context: mockContext,
      core: { info: () => {}, warning: () => {} },
      markdownPath: mdPath,
    });
    expect(second).toEqual({ action: 'updated', commentId: 101 });
    expect(commentsStore.length).toBe(1);
    expect(commentsStore[0]?.body).toContain('Updated Report');

    expect(findStickyComment(commentsStore, 'other-key')).toBeUndefined();

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalizes local file URIs safely even outside POSIX separators', () => {
    expect(formatArtifactLocationUri('https://agentlens.dev/docs')).toBe('https://agentlens.dev/docs');
  });

  it('hardens Action invocation, flag/output injection guards, and bot comment filtering', () => {
    expect(() =>
      buildCliArgs({
        target: '--config=malicious.json',
        reportPath: '/tmp/r.json',
        markdownPath: '/tmp/m.md',
      })
    ).toThrow(/Invalid audit target/);

    expect(() =>
      resolveCliInvocation({
        cwd: os.tmpdir(),
        actionDir: os.tmpdir(),
        version: '1.0.0 --shell',
        existsSync: () => false,
      })
    ).toThrow(/Invalid agentlens-version/);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-gh-out-'));
    try {
      const ghOutFile = path.join(tmpOut, 'github_output');
      writeActionOutputs({ payload: 'ok\rnext=forged' }, ghOutFile);
      const written = fs.readFileSync(ghOutFile, 'utf8');
      expect(written).toMatch(/^payload<<EOF_/m);

      // Untrusted user comment carrying sticky marker must not match ahead of bot ownership check
      const untrustedComments = [
        { id: 1, user: { type: 'User', login: 'attacker' }, body: `${STICKY_PR_COMMENT_MARKER}\nspoof` },
        { id: 2, user: { type: 'Bot', login: 'github-actions[bot]' }, body: `${STICKY_PR_COMMENT_MARKER}\nreal` },
      ];
      expect(findStickyComment(untrustedComments)?.id).toBe(2);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
