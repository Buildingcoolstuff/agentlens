import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build as viteBuild } from 'vite';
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
});
