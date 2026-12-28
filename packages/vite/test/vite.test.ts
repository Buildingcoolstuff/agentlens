import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build as viteBuild, createServer } from 'vite';
import type { FactsConfig } from '@agentlens/schema';
import { agentlens, AgentLensBuildError } from '../src/index.js';

function createValidConfig(reviewBy = '2028-12-31'): FactsConfig {
  return {
    version: '1.0',
    entity: {
      id: 'https://garuda.shoes/#organization',
      name: 'Garuda Athletics',
      legalName: 'Garuda Athletics Inc.',
      url: 'https://garuda.shoes',
      logo: 'https://garuda.shoes/logo.png',
      foundingDate: '2024-01-01',
      countryOfOrigin: 'US',
      sameAs: ['https://www.wikidata.org/entity/Q11000000'],
    },
    offerings: [
      {
        id: 'velocity-x9',
        name: 'Garuda Velocity X9',
        category: 'Footwear > Running',
        price: 249,
        priceCurrency: 'USD',
        availability: 'InStock',
        asOf: '2026-01-01',
        quotableSummary:
          'Garuda Velocity X9 is a carbon-plated marathon road racing shoe engineered for paved track competition, featuring a 40mm heel stack, weighing 198g, and priced at 249 USD with 8mm heel drop.',
        specs: {
          weight: '198g',
        },
      },
    ],
    ncs: {
      schemaVersion: 'ncs:v1',
      constraints: [
        {
          id: 'nc-waterproof',
          capability: 'waterproof',
          value: false,
          modality: 'cannot',
          statement: 'No. Garuda Velocity X9 is not waterproof and must only be worn on dry roads.',
          asOf: '2026-01-01',
          reviewBy,
          evidence: 'https://garuda.shoes/specs',
          aliases: ['waterproof', 'wet weather'],
        },
      ],
      closedWorld: [],
    },
    site: {
      canonicalDomain: 'https://garuda.shoes',
      defaultLocale: 'en-US',
      robotsMode: 'permissive',
    },
  };
}

describe('@agentlens/vite — Vite/Rollup Build Plugin (Issue #36)', () => {
  it(
    'runs inside a genuine Vite production build, emits public + dist artifacts, and audits output HTML',
    async () => {
      const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-vite-build-')));
      try {
        fs.writeFileSync(
          path.join(tmpDir, 'facts.config.json'),
          JSON.stringify(createValidConfig(), null, 2)
        );
        fs.writeFileSync(
          path.join(tmpDir, 'index.html'),
          `<!DOCTYPE html>
<html>
  <head><title>Garuda Velocity X9</title></head>
  <body>
    <main>
      <h1>Garuda Velocity X9</h1>
      <p>Garuda Velocity X9 is a carbon-plated marathon road racing shoe calibrated to 198g weight and 40mm heel stack priced at $249 USD for paved dry road running competitions.</p>
    </main>
  </body>
</html>`
        );

        let capturedAudits: number = 0;
        let capturedTargetUrl: string | undefined;

        await viteBuild({
          root: tmpDir,
          logLevel: 'silent',
          build: {
            outDir: 'dist',
            emptyOutDir: true,
          },
          plugins: [
            agentlens({
              failOnExpiredConstraints: true,
              emitLlmsTxt: true,
              strictPronounChecks: true,
              auditBuildOutput: true,
              threshold: 0,
              silent: true,
              onAuditReport(results) {
                capturedAudits = results.length;
                capturedTargetUrl = results[0]?.report.targetUrl;
              },
            }),
          ],
        });

        expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);
        expect(
          fs.existsSync(path.join(tmpDir, 'public', '.well-known', 'brand-facts.json'))
        ).toBe(true);
        expect(fs.existsSync(path.join(tmpDir, 'dist', 'llms.txt'))).toBe(true);
        expect(
          fs.existsSync(path.join(tmpDir, 'dist', '.well-known', 'brand-facts.json'))
        ).toBe(true);
        expect(capturedAudits).toBe(1);
        expect(capturedTargetUrl).toBe(
          pathToFileURL(path.join(tmpDir, 'dist', 'index.html')).href
        );
        expect(capturedTargetUrl).toMatch(/^file:\/\/\/(?!\/)/);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000
  );

  it(
    'aborts Vite production build when NCS constraints are expired',
    async () => {
      const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-vite-expired-')));
      try {
        fs.writeFileSync(
          path.join(tmpDir, 'facts.config.json'),
          JSON.stringify(createValidConfig('2023-05-01'), null, 2)
        );
        fs.writeFileSync(
          path.join(tmpDir, 'index.html'),
          '<!doctype html><html><body><h1>Test</h1></body></html>'
        );

        await expect(
          viteBuild({
            root: tmpDir,
            logLevel: 'silent',
            plugins: [
              agentlens({
                failOnExpiredConstraints: true,
                referenceDate: new Date('2026-12-08T00:00:00Z'),
                silent: true,
              }),
            ],
          })
        ).rejects.toThrowError(AgentLensBuildError);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000
  );

  it(
    'dev middleware serves live routes without mutating public/ and returns HTTP 500 instead of stale public/ fallback on broken or missing config',
    async () => {
      const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-vite-dev-')));
      const publicDir = path.join(tmpDir, 'public');
      const wellKnownDir = path.join(publicDir, '.well-known');
      fs.mkdirSync(wellKnownDir, { recursive: true });
      fs.writeFileSync(path.join(publicDir, 'llms.txt'), 'STALE_LLMS_SENTINEL');
      fs.writeFileSync(path.join(wellKnownDir, 'brand-facts.json'), '{"stale":true}');
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig('2028-12-31'), null, 2)
      );
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body><h1>Dev Server</h1></body></html>'
      );

      let server: Awaited<ReturnType<typeof createServer>> | undefined;
      try {
        server = await createServer({
          root: tmpDir,
          logLevel: 'silent',
          server: { host: '127.0.0.1', port: 0 },
          plugins: [
            agentlens({
              failOnExpiredConstraints: true,
              emitLlmsTxt: true,
              emitBrandFacts: true,
              referenceDate: new Date('2026-12-08T00:00:00Z'),
              silent: true,
            }),
          ],
        });

        await server.listen();
        const address = server.httpServer?.address();
        if (!address || typeof address === 'string') {
          throw new Error('Expected Vite dev server to bind an ephemeral TCP port');
        }
        const baseUrl = `http://127.0.0.1:${address.port}`;

        // 1. Dev server buildStart() did not overwrite public/ and serves live config routes
        expect(fs.readFileSync(path.join(publicDir, 'llms.txt'), 'utf8')).toBe('STALE_LLMS_SENTINEL');

        const okLlms = await fetch(`${baseUrl}/llms.txt`);
        expect(okLlms.status).toBe(200);
        expect(okLlms.headers.get('cache-control')).toBe('no-store');
        const okLlmsText = await okLlms.text();
        expect(okLlmsText).toContain('# Garuda Athletics');
        expect(okLlmsText).not.toContain('STALE_LLMS_SENTINEL');

        const okFull = await fetch(`${baseUrl}/llms-full.txt`);
        expect(okFull.status).toBe(200);
        expect(await okFull.text()).toContain('## Canonical JSON-LD Graph');

        const okFacts = await fetch(`${baseUrl}/.well-known/brand-facts.json`);
        expect(okFacts.status).toBe(200);
        expect(await okFacts.text()).toContain('Garuda Athletics');

        // 2. Corrupt JSON must return HTTP 500 + Cache-Control: no-store, never stale public/ fallback
        fs.writeFileSync(path.join(tmpDir, 'facts.config.json'), '{ broken json');

        const badLlms = await fetch(`${baseUrl}/llms.txt`);
        expect(badLlms.status).toBe(500);
        expect(badLlms.headers.get('cache-control')).toBe('no-store');
        expect(badLlms.headers.get('content-type')).toContain('application/json');
        const badLlmsText = await badLlms.text();
        expect(badLlmsText).toContain('[agentlens/vite]');
        expect(badLlmsText).not.toContain('STALE_LLMS_SENTINEL');

        const badFull = await fetch(`${baseUrl}/llms-full.txt`);
        expect(badFull.status).toBe(500);
        expect(badFull.headers.get('cache-control')).toBe('no-store');
        expect(await badFull.text()).toContain('[agentlens/vite]');

        const badFacts = await fetch(`${baseUrl}/.well-known/brand-facts.json`);
        expect(badFacts.status).toBe(500);
        expect(badFacts.headers.get('cache-control')).toBe('no-store');
        const badFactsText = await badFacts.text();
        expect(badFactsText).toContain('[agentlens/vite]');
        expect(badFactsText).not.toContain('"stale":true');

        // 3. Expired NCS constraint must return HTTP 500
        fs.writeFileSync(
          path.join(tmpDir, 'facts.config.json'),
          JSON.stringify(createValidConfig('2022-01-01'), null, 2)
        );
        const expiredRes = await fetch(`${baseUrl}/llms.txt`);
        expect(expiredRes.status).toBe(500);
        expect(expiredRes.headers.get('cache-control')).toBe('no-store');
        expect(await expiredRes.text()).toContain('[agentlens/vite]');

        // 4. Deleting facts.config.json must return HTTP 500, never stale public/llms.txt
        fs.unlinkSync(path.join(tmpDir, 'facts.config.json'));
        const missingRes = await fetch(`${baseUrl}/llms.txt`);
        expect(missingRes.status).toBe(500);
        expect(missingRes.headers.get('cache-control')).toBe('no-store');
        const missingText = await missingRes.text();
        expect(missingText).toContain('[agentlens/vite]');
        expect(missingText).not.toContain('STALE_LLMS_SENTINEL');
      } finally {
        await server?.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000
  );
});
