// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { FactsConfigSchema } from '@agentlens/schema';
import {
  buildOgImagePath,
  buildPermalinkPath,
  extractSuspenseMarkers,
  generateOpenGraphSvg,
  isSafePublicHostname,
  normalizeStudioUrl,
  parsePermalinkTarget,
  runStudioAudit,
  STUDIO_PRESETS,
} from '../src/engine/studioAudit.js';
import { handleAuditApiRequest } from '../functions/api/audit.js';
import { handleBadgeApiRequest } from '../functions/api/badge.js';
import { handleLeaderboardApiRequest } from '../functions/api/leaderboard.js';
import { handleOgApiRequest } from '../functions/api/og.js';
import {
  filterAndSortLeaderboard,
  getGeoBenchmarkSnapshot,
  isLeaderboardPathname,
} from '../src/engine/leaderboard.js';
import App from '../src/App.js';

describe('@agentlens/studio — Web Studio & GEO Audit Engine (Issue #33)', () => {
  it('normalizes URLs, enforces SSRF private host protections, and parses /audit permalinks', () => {
    expect(normalizeStudioUrl('github.com')).toBe('https://github.com/');
    expect(normalizeStudioUrl('https://stripe.com/pricing')).toBe('https://stripe.com/pricing');
    expect(() => normalizeStudioUrl('ftp://invalid.example')).toThrow(/http/);

    expect(isSafePublicHostname('github.com')).toBe(true);
    expect(isSafePublicHostname('localhost')).toBe(false);
    expect(isSafePublicHostname('127.0.0.1')).toBe(false);
    expect(isSafePublicHostname('10.0.0.5')).toBe(false);
    expect(isSafePublicHostname('192.168.1.1')).toBe(false);
    expect(isSafePublicHostname('169.254.169.254')).toBe(false);
    expect(isSafePublicHostname('::1')).toBe(false);

    expect(buildPermalinkPath('https://github.com/vercel/next.js/')).toBe(
      '/audit/github.com/vercel/next.js'
    );
    expect(parsePermalinkTarget('/audit/github.com')).toBe('https://github.com/');
    expect(parsePermalinkTarget('/')).toBeNull();
  });

  it('scores all Studio presets deterministically and synthesizes valid FactsConfigSchema artifacts', () => {
    const garuda = STUDIO_PRESETS.find((p) => p.id === 'garuda-csr')!;
    const acme = STUDIO_PRESETS.find((p) => p.id === 'acme-verified')!;
    const blindSpa = STUDIO_PRESETS.find((p) => p.id === 'spa-blind-shell')!;

    const garudaAudit = runStudioAudit({
      targetUrl: garuda.targetUrl,
      rawHtml: garuda.rawHtml,
      hydratedHtml: garuda.hydratedHtml,
      robotsTxt: garuda.robotsTxt,
      mode: 'preset',
    });
    expect(garudaAudit.suspenseMarkers.length).toBe(2);
    expect(garudaAudit.report.ghostElements.length).toBeGreaterThan(0);
    expect(FactsConfigSchema.safeParse(garudaAudit.artifacts.factsConfig).success).toBe(true);
    expect(garudaAudit.artifacts.llmsTxt).toContain('## Boundaries & Negative Constraints (ncs:v1)');

    const acmeAudit = runStudioAudit({
      targetUrl: acme.targetUrl,
      rawHtml: acme.rawHtml,
      hydratedHtml: acme.hydratedHtml,
      robotsTxt: acme.robotsTxt,
      mode: 'preset',
    });
    expect(acmeAudit.report.sFetch).toBeGreaterThanOrEqual(85);
    expect(acmeAudit.report.blindnessGap).toBe(0);

    const spaAudit = runStudioAudit({
      targetUrl: blindSpa.targetUrl,
      rawHtml: blindSpa.rawHtml,
      hydratedHtml: blindSpa.hydratedHtml,
      robotsTxt: blindSpa.robotsTxt,
      mode: 'preset',
    });
    expect(spaAudit.report.hardGatesTriggered).toContain('EMPTY_CSR_SHELL');
    expect(spaAudit.report.blindnessGap).toBeGreaterThan(20);
  });

  it('generates XML-escaped 1200x630 OpenGraph SVG cards cleanly', () => {
    const svg = generateOpenGraphSvg({
      domain: 'github.com<script>',
      sFetch: 91,
      sRender: 95,
      blindnessGap: 4,
      ghostCount: 0,
    });
    expect(svg).toContain('width="1200"');
    expect(svg).toContain('height="630"');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('github.com&lt;script&gt;');
  });

  it('extracts Next.js streaming suspense traps reliably', () => {
    const traps = extractSuspenseMarkers(
      '<div hidden id="S:1">$99</div><template id="B:2">Loading</template>'
    );
    expect(traps.length).toBe(2);
    expect(traps[0]?.id).toBe('S:1');
    expect(traps[1]?.id).toBe('B:2');
  });

  it('handles Edge API POST sandbox audits, SSRF blocking, and /api/og SVG responses', async () => {
    const blockedRes = await handleAuditApiRequest(
      new Request('https://studio.agentlens.dev/api/audit?url=http://127.0.0.1:8080/secret')
    );
    expect(blockedRes.status).toBe(400);

    const sandboxRes = await handleAuditApiRequest(
      new Request('https://studio.agentlens.dev/api/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://demo.example.com',
          rawHtml: '<html><body><h1>Demo</h1><p>Initial SSR body text.</p></body></html>',
          hydratedHtml: '<html><body><h1>Demo</h1><p>Initial SSR body text plus $199 price.</p></body></html>',
        }),
      })
    );
    expect(sandboxRes.status).toBe(200);
    const json = (await sandboxRes.json()) as {
      report: { sFetch: number };
      permalinkPath: string;
      ogImagePath: string;
    };
    expect(typeof json.report.sFetch).toBe('number');
    expect(json.permalinkPath).toBe('/audit/demo.example.com');
    expect(json.ogImagePath).toContain('/api/og?');

    const ogRes = handleOgApiRequest(
      new Request('https://studio.agentlens.dev/api/og?domain=github.com&sFetch=94&sRender=96&gap=2')
    );
    expect(ogRes.status).toBe(200);
    expect(ogRes.headers.get('Content-Type')).toContain('image/svg+xml');
    expect(await ogRes.text()).toContain('github.com');

    expect(
      buildOgImagePath('https://github.com', {
        targetUrl: 'https://github.com',
        auditedAt: '2026-12-10T00:00:00Z',
        durationMs: 1,
        sFetch: 88,
        sRender: 92,
        blindnessGap: 4,
        status: 'pass',
        hardGatesTriggered: [],
        pillars: {
          robots: { score: 100, weight: 0.15, deductions: [], passedChecks: [] },
          renderParity: { score: 85, weight: 0.25, deductions: [], passedChecks: [] },
          quotability: { score: 85, weight: 0.15, deductions: [], passedChecks: [] },
          jsonld: { score: 85, weight: 0.15, deductions: [], passedChecks: [] },
          entityFreshness: { score: 85, weight: 0.1, deductions: [], passedChecks: [] },
          negativeBoundaries: { score: 85, weight: 0.1, deductions: [], passedChecks: [] },
          continuity: { score: 85, weight: 0.1, deductions: [], passedChecks: [] },
        },
        ghostElements: [],
        deductions: [],
      })
    ).toContain('domain=github.com');
  });

  it('renders Studio App UI with score dials, Dual-DOM diff inspector, and 1-click artifact tabs', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(React.createElement(App));
    });

    expect(container.textContent).toContain('AgentLens Studio');
    expect(container.textContent).toContain('S_fetch (AI Crawler)');
    expect(container.textContent).toContain('S_render (Human DOM)');
    expect(container.textContent).toContain('Side-by-Side Dual-DOM Diff Inspector');
    expect(container.textContent).toContain('1-Click Machine Artifact Generator');
    expect(container.textContent).toContain('Download llms.txt');
    expect(container.textContent).toContain('Get Badge');

    const getBadgeButton = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Get Badge')
    );
    expect(getBadgeButton).toBeDefined();

    act(() => {
      getBadgeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Get Dynamic SVG README Badge');
    expect(dialog?.textContent).toContain('Markdown Snippet (GitHub README)');
    expect(dialog?.textContent).toContain('HTML Snippet (Docs / Landing Footer)');
    expect(dialog?.textContent).toContain('Shields.io Custom Endpoint URL');
    expect(dialog?.textContent).toContain('Download .SVG');

    const closeButton = container.querySelector('button[aria-label="Close Badge Modal"]');
    act(() => {
      closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('serves deterministic preview badges, rejects score spoofing on third-party domains, and hardens Studio APIs', async () => {
    const greenRes = await handleBadgeApiRequest(
      new Request('https://studio.agentlens.dev/api/badge?score=94&label=GEO%20Readiness')
    );
    expect(greenRes.status).toBe(200);
    expect(greenRes.headers.get('Content-Type')).toContain('image/svg+xml');
    expect(greenRes.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(greenRes.headers.get('Cache-Control')).toBe('no-store');
    const greenSvg = await greenRes.text();
    expect(greenSvg).toContain('#10b981');
    expect(greenSvg).toContain('94/100');

    const shieldsRes = await handleBadgeApiRequest(
      new Request('https://studio.agentlens.dev/api/badge?score=68&format=shields')
    );
    expect(shieldsRes.status).toBe(200);
    expect(shieldsRes.headers.get('Content-Type')).toContain('application/json');
    expect(await shieldsRes.json()).toEqual({
      schemaVersion: 1,
      label: 'GEO Readiness',
      message: '68/100',
      color: 'yellow',
    });

    // Must block attempts to spoof score on a real domain or URL
    const spoofRes = await handleBadgeApiRequest(
      new Request('https://studio.agentlens.dev/api/badge?domain=garuda.dev&score=100')
    );
    expect(spoofRes.status).toBe(400);
    expect(await spoofRes.text()).toContain('score override disallowed');

    const missingRes = await handleBadgeApiRequest(
      new Request('https://studio.agentlens.dev/api/badge')
    );
    expect(missingRes.status).toBe(400);
    expect(await missingRes.text()).toContain('missing url');

    const ssrfRes = await handleBadgeApiRequest(
      new Request('https://studio.agentlens.dev/api/badge?domain=http://127.0.0.1:8080')
    );
    expect(ssrfRes.status).toBe(200);
    expect(ssrfRes.headers.get('Content-Type')).toContain('image/svg+xml');
    expect(await ssrfRes.text()).toContain('blocked');

    // Extended SSRF host checks + reversed Suspense attrs + /api/audit OPTIONS & CSP headers
    expect(isSafePublicHostname('localhost.')).toBe(false);
    expect(isSafePublicHostname('100.64.0.1')).toBe(false);
    expect(isSafePublicHostname('::ffff:127.0.0.1')).toBe(false);

    const reversedMarkers = extractSuspenseMarkers('<div id="S:42" hidden>$499</div>');
    expect(reversedMarkers).toEqual([
      { id: 'S:42', tag: 'div', snippet: '$499' },
    ]);

    const preflight = await handleAuditApiRequest(
      new Request('https://studio.agentlens.dev/api/audit', { method: 'OPTIONS' })
    );
    expect(preflight.status).toBe(204);

    const ogEmpty = handleOgApiRequest(
      new Request('https://studio.agentlens.dev/api/og?domain=&sFetch=')
    );
    expect(ogEmpty.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(ogEmpty.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await ogEmpty.text()).toContain('agentlens.dev');
  });

  it('serves /api/leaderboard with filtering/sorting and renders Studio GEO 1000 Index UI (Issue #42)', async () => {
    expect(isLeaderboardPathname('/leaderboard')).toBe(true);
    expect(isLeaderboardPathname('/leaderboard/')).toBe(true);
    expect(isLeaderboardPathname('/audit/stripe.com')).toBe(false);

    const snapshot = getGeoBenchmarkSnapshot();
    expect(snapshot.stats.auditedCount).toBeGreaterThanOrEqual(50);

    const filteredByGap = filterAndSortLeaderboard(snapshot.entries, {
      failureTag: 'suspense-trap',
      sortBy: 'blindnessGap',
    });
    expect(filteredByGap.length).toBeGreaterThan(0);
    expect(filteredByGap[0]!.blindnessGap).toBeGreaterThan(0);

    const apiRes = handleLeaderboardApiRequest(
      new Request('https://studio.agentlens.dev/api/leaderboard?q=stripe&limit=5')
    );
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('Content-Type')).toContain('application/json');
    const apiJson = (await apiRes.json()) as {
      totalMatched: number;
      entries: Array<{ domain: string }>;
    };
    expect(apiJson.totalMatched).toBe(1);
    expect(apiJson.entries[0]?.domain).toBe('stripe.com');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(React.createElement(App));
    });

    const leaderboardTab = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('GEO 1000 Index')
    );
    expect(leaderboardTab).toBeDefined();

    act(() => {
      leaderboardTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="geo-leaderboard-view"]')).not.toBeNull();
    expect(container.textContent).toContain('GEO 1000 Global Benchmark Index');
    expect(container.textContent).toContain('stripe.com');
    expect(container.textContent).toContain('Live Audit');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
