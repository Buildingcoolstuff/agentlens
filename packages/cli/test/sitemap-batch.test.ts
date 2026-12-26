import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { diffDualDOM } from '@agentlens/core';
import {
  parseSitemapXml,
  discoverSitemapUrls,
  crawlSitemapBatch,
  resolveSitemapSourceInput,
} from '../src/sitemap.js';
import {
  aggregateBatchResults,
  computeMedian,
  generateBatchMarkdownReport,
  generateExecutiveSingleMarkdownReport,
} from '../src/batch.js';
import { generateBatchSarifReport } from '../src/sarif.js';
import { auditCommand } from '../src/commands/audit.js';

const RICH_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Garuda Velocity X9</title>
    <meta name="description" content="Garuda Velocity X9 costs $149 USD, weighs 210 grams, and ships globally with 24-month warranty." />
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Product",
        "@id": "https://garuda.dev/x9#product",
        "name": "Garuda Velocity X9",
        "dateModified": "2026-11-01T00:00:00Z",
        "sameAs": ["https://www.wikidata.org/entity/Q105638"]
      }
    </script>
  </head>
  <body>
    <main data-agent-section="overview">
      <h1>Garuda Velocity X9</h1>
      <p>Garuda Velocity X9 weighs 210g, costs $149 USD, includes a carbon plate, and delivers 42km endurance.</p>
    </main>
    <script src="https://cdn.jsdelivr.net/npm/@agentlens/runtime/dist/continuity.iife.js" defer></script>
  </body>
</html>`;

const WEAK_CSR_HTML = `<!doctype html>
<html>
  <head><title>App Shell</title></head>
  <body>
    <div id="root"></div>
    <div hidden id="S:1">$299 USD Pro Plan</div>
    <script src="/bundle.js"></script>
  </body>
</html>`;

const MEDIUM_HTML = `<!doctype html>
<html>
  <head><title>Pricing Guide</title></head>
  <body>
    <main>
      <h1>Pricing Guide</h1>
      <p>Enterprise licenses start at $49 USD per seat with 99.9% SLA uptime.</p>
    </main>
  </body>
</html>`;

describe('agentlens CLI — Sitemap XML Discovery & Batch Crawler (Issues #12 & #41)', () => {
  it('parses standard <urlset>, <sitemapindex>, CDATA, comments, and XML entities', () => {
    const urlsetXml = `<?xml version="1.0" encoding="UTF-8"?>
    <!-- generated -->
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://garuda.dev/products?a=1&amp;b=2</loc></url>
      <url><loc><![CDATA[https://garuda.dev/about]]></loc></url>
    </urlset>`;

    const parsed = parseSitemapXml(urlsetXml);
    expect(parsed.childSitemaps).toEqual([]);
    expect(parsed.urls).toEqual([
      'https://garuda.dev/products?a=1&b=2',
      'https://garuda.dev/about',
    ]);

    const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://garuda.dev/sitemap-products.xml</loc></sitemap>
      <sitemap><loc>https://garuda.dev/sitemap-blog.xml.gz</loc></sitemap>
    </sitemapindex>`;

    const indexParsed = parseSitemapXml(indexXml);
    expect(indexParsed.urls).toEqual([]);
    expect(indexParsed.childSitemaps).toEqual([
      'https://garuda.dev/sitemap-products.xml',
      'https://garuda.dev/sitemap-blog.xml.gz',
    ]);
  });

  it('resolves --sitemap source strings and positional URLs cleanly', () => {
    expect(resolveSitemapSourceInput('https://garuda.dev/sitemap.xml')).toBe(
      'https://garuda.dev/sitemap.xml'
    );
    expect(resolveSitemapSourceInput(true, 'https://garuda.dev/pricing')).toBe(
      'https://garuda.dev/sitemap.xml'
    );
    expect(resolveSitemapSourceInput(true, 'https://garuda.dev/custom-map.xml')).toBe(
      'https://garuda.dev/custom-map.xml'
    );
    expect(() => resolveSitemapSourceInput(true)).toThrow('Missing sitemap');
  });

  it('recursively discovers URLs from <sitemapindex> including .xml.gz with cycle guard and --limit', async () => {
    const indexXml = `<sitemapindex>
      <sitemap><loc>https://garuda.dev/sitemap-1.xml</loc></sitemap>
      <sitemap><loc>https://garuda.dev/sitemap-2.xml.gz</loc></sitemap>
      <sitemap><loc>https://garuda.dev/sitemap.xml</loc></sitemap>
    </sitemapindex>`;

    const child1Xml = `<urlset>
      <url><loc>https://garuda.dev/p1</loc></url>
      <url><loc>https://garuda.dev/p2</loc></url>
      <url><loc>file:///etc/passwd</loc></url>
    </urlset>`;

    const child2Xml = `<urlset>
      <url><loc>https://garuda.dev/p2</loc></url>
      <url><loc>https://garuda.dev/p3</loc></url>
      <url><loc>https://garuda.dev/p4</loc></url>
    </urlset>`;

    const gzipChild2 = zlib.gzipSync(Buffer.from(child2Xml, 'utf8'));

    const mockFetch = (async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (target === 'https://garuda.dev/sitemap.xml') {
        return new Response(indexXml, { status: 200 });
      }
      if (target === 'https://garuda.dev/sitemap-1.xml') {
        return new Response(child1Xml, { status: 200 });
      }
      if (target === 'https://garuda.dev/sitemap-2.xml.gz') {
        return new Response(new Uint8Array(gzipChild2), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const result = await discoverSitemapUrls('https://garuda.dev/sitemap.xml', {
      limit: 3,
      fetchFn: mockFetch,
    });

    expect(result.scannedSitemaps).toEqual([
      'https://garuda.dev/sitemap.xml',
      'https://garuda.dev/sitemap-1.xml',
      'https://garuda.dev/sitemap-2.xml.gz',
    ]);
    // Excludes malicious file:// URL and deduplicates p2
    expect(result.urls).toEqual([
      'https://garuda.dev/p1',
      'https://garuda.dev/p2',
      'https://garuda.dev/p3',
    ]);
    expect(result.totalFoundBeforeLimit).toBe(4);
    expect(result.truncated).toBe(true);
  });

  it('crawls URLs concurrently, caches robots.txt per origin, and handles upstream errors cleanly', async () => {
    let robotsCalls = 0;
    const progressCalls: Array<{ completed: number; total: number }> = [];

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://garuda.dev/robots.txt') {
        robotsCalls += 1;
        return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      }
      if (url.endsWith('/ok-rich')) return new Response(RICH_HTML, { status: 200 });
      if (url.endsWith('/ok-med')) return new Response(MEDIUM_HTML, { status: 200 });
      if (url.endsWith('/bad-csr')) return new Response(WEAK_CSR_HTML, { status: 200 });
      if (url.endsWith('/broken')) return new Response('Server Error', { status: 502 });
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const urls = [
      'https://garuda.dev/ok-rich',
      'https://garuda.dev/ok-med',
      'https://garuda.dev/bad-csr',
      'https://garuda.dev/broken',
    ];

    const pages = await crawlSitemapBatch(urls, {
      concurrency: 3,
      delayMs: 0,
      fetchFn: mockFetch,
      onProgress: (completed, total) => {
        progressCalls.push({ completed, total });
      },
    });

    expect(robotsCalls).toBe(1);
    expect(pages.length).toBe(4);
    expect(progressCalls.length).toBe(4);
    expect(pages.filter((p) => p.ok).length).toBe(3);
    expect(pages[3]!.ok).toBe(false);
    expect(pages[3]!.statusCode).toBe(502);

    const summary = aggregateBatchResults('https://garuda.dev/sitemap.xml', pages, {
      scannedSitemaps: ['https://garuda.dev/sitemap.xml'],
      totalDiscovered: 4,
      truncated: false,
      limit: 50,
      concurrency: 3,
      threshold: 70,
      durationMs: 120,
    });

    expect(summary.auditedCount).toBe(3);
    expect(summary.fetchErrorCount).toBe(1);
    expect(summary.medianSFetch).toBe(
      computeMedian(pages.filter((p) => p.report).map((p) => p.report!.sFetch))
    );
    expect(summary.worstUrls[0]!.url).toBe('https://garuda.dev/bad-csr');
    expect(summary.topDeductions.length).toBeGreaterThan(0);

    const md = generateBatchMarkdownReport(summary);
    expect(md).toContain('AgentLens Enterprise Domain GEO Report');
    expect(md).toContain('Worst-Performing 5 URLs');
    expect(md).toContain('Domain-Wide Point Loss Breakdown');
    expect(md).toContain('Exact Remediation Code Snippets');
    expect(md).toContain('Audited URLs Appendix');

    const sarif = generateBatchSarifReport(
      pages.map((p) => p.report!).filter(Boolean)
    );
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0]!.results.length).toBeGreaterThan(0);
  });

  it('executes auditCommand end-to-end with --sitemap, --format json,md,sarif, and --output <dir>', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-sitemap-e2e-'));
    const outDir = path.join(tmpDir, 'agency-reports');

    const sitemapXml = `<urlset>
      <url><loc>https://garuda.dev/p1</loc></url>
      <url><loc>https://garuda.dev/p2</loc></url>
      <url><loc>https://garuda.dev/p3</loc></url>
    </urlset>`;

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://garuda.dev/sitemap.xml') {
        return new Response(sitemapXml, { status: 200 });
      }
      if (url === 'https://garuda.dev/robots.txt') {
        return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      }
      if (url.endsWith('/p3')) {
        return new Response(MEDIUM_HTML, { status: 200 });
      }
      return new Response(RICH_HTML, { status: 200 });
    }) as typeof fetch;

    try {
      const batchRes = await auditCommand(undefined, {
        sitemap: 'https://garuda.dev/sitemap.xml',
        limit: 2,
        concurrency: 2,
        delay: 0,
        threshold: '70',
        format: 'json,md,sarif',
        output: outDir,
        fetchFn: mockFetch,
        exitOnFail: false,
      });

      expect(batchRes.passed).toBe(true);
      expect(batchRes.batchReport).toBeDefined();
      expect(batchRes.batchReport!.auditedCount).toBe(2);
      expect(batchRes.batchReport!.truncated).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'agentlens-batch-report.json'))).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'agentlens-batch-report.md'))).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'agentlens-batch.sarif'))).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'agentlens-badge.svg'))).toBe(true);

      const badgeSvg = fs.readFileSync(path.join(outDir, 'agentlens-badge.svg'), 'utf8');
      expect(badgeSvg).toContain('Domain GEO');

      // Also verify single-target --format md --output <dir> includes agency remediation snippets
      const singleHtmlPath = path.join(tmpDir, 'page.html');
      const singleOutDir = path.join(tmpDir, 'single-out');
      fs.writeFileSync(singleHtmlPath, WEAK_CSR_HTML, 'utf8');

      const singleRes = await auditCommand(singleHtmlPath, {
        format: 'json,md',
        output: singleOutDir,
        badge: false,
        threshold: '0',
        exitOnFail: false,
      });
      // WEAK_CSR_HTML contains only <head><title> and <div hidden id="S:1"> (0 visible body words)
      expect(diffDualDOM(WEAK_CSR_HTML, WEAK_CSR_HTML).rawWordCount).toBe(0);
      expect(singleRes.report.hardGatesTriggered).toContain('NO_VISIBLE_CONTENT');
      expect(singleRes.passed).toBe(false);
      expect(singleRes.markdown).toContain('Exact Remediation Code Snippets');
      expect(fs.existsSync(path.join(singleOutDir, 'agentlens-report.json'))).toBe(true);
      expect(fs.existsSync(path.join(singleOutDir, 'agentlens-summary.md'))).toBe(true);
      expect(fs.existsSync(path.join(singleOutDir, 'agentlens-badge.svg'))).toBe(false);

      const executiveSingle = generateExecutiveSingleMarkdownReport(singleRes.report);
      expect(executiveSingle).toContain('Exact Remediation Code Snippets');

      // Relative --json export resolves inside --output directory and invalid flags fail before creating dir
      const visibleHtmlPath = path.join(tmpDir, 'visible-page.html');
      fs.writeFileSync(visibleHtmlPath, RICH_HTML, 'utf8');
      const relJsonOutDir = path.join(tmpDir, 'rel-json-out');
      const customRelRes = await auditCommand(visibleHtmlPath, {
        output: relJsonOutDir,
        json: 'nested/custom-report.json',
        badge: false,
        threshold: '0',
        exitOnFail: false,
      });
      expect(customRelRes.passed).toBe(true);
      expect(fs.existsSync(path.join(relJsonOutDir, 'nested/custom-report.json'))).toBe(true);

      const nonExistentDir = path.join(tmpDir, 'should-not-be-created');
      await expect(
        auditCommand('https://garuda.dev', {
          threshold: '80abc',
          output: nonExistentDir,
          exitOnFail: false,
        })
      ).rejects.toThrow(/Invalid value for --threshold/);
      expect(fs.existsSync(nonExistentDir)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
