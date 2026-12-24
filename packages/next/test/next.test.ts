import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FactsConfig } from '@agentlens/schema';
import {
  AgentLensBuildError,
  AgentLensWebpackPlugin,
  auditNextBuildOutput,
  resetNextPluginCache,
  withAgentLens,
  type NextConfig,
  type NextWebpackConfig,
} from '../src/index.js';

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

describe('@agentlens/next — Next.js Build-Time Plugin (Issue #36)', () => {
  beforeEach(() => {
    resetNextPluginCache();
  });

  it('supports Issue #36 single-object signature and compiles public artifacts on Next config resolution', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-sig1-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig(), null, 2)
      );

      const exportedFn = withAgentLens({
        cwd: tmpDir,
        failOnExpiredConstraints: true,
        emitLlmsTxt: true,
        strictPronounChecks: true,
        silent: true,
      });

      const resolved = await exportedFn('phase-production-build', {
        defaultConfig: { reactStrictMode: true },
      });

      if (typeof resolved === 'function') {
        throw new Error('Expected resolved NextConfig object, received NextConfigFactory');
      }

      expect(resolved.reactStrictMode).toBe(true);
      expect(typeof resolved.webpack).toBe('function');
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);
      expect(
        fs.existsSync(path.join(tmpDir, 'public', '.well-known', 'brand-facts.json'))
      ).toBe(true);
      expect(
        fs.readFileSync(path.join(tmpDir, 'public', 'llms.txt'), 'utf8')
      ).toContain('## Boundaries & Negative Constraints (ncs:v1)');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports wrapping existing nextConfig and attaches AgentLensWebpackPlugin without losing user webpack hook', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-webpack-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig(), null, 2)
      );

      let userWebpackCalled = false;
      const baseConfig: NextConfig = {
        images: { unoptimized: true },
        webpack(cfg: NextWebpackConfig) {
          userWebpackCalled = true;
          return cfg;
        },
      };

      const enhanced = withAgentLens(baseConfig, {
        cwd: tmpDir,
        validateOnLoad: false,
        silent: true,
      });

      expect(enhanced.images).toEqual({ unoptimized: true });
      const webpackCfg: NextWebpackConfig = { plugins: [] };
      enhanced.webpack?.(webpackCfg, { dev: false, isServer: false });

      expect(userWebpackCalled).toBe(true);
      expect(webpackCfg.plugins?.length).toBe(1);
      expect(webpackCfg.plugins?.[0]).toBeInstanceOf(AgentLensWebpackPlugin);

      // Simulate Webpack beforeCompile hook
      let tapPromiseFn: (() => Promise<void>) | undefined;
      webpackCfg.plugins?.[0]?.apply?.({
        hooks: {
          beforeCompile: {
            tapPromise(_name: string, fn: () => Promise<void>) {
              tapPromiseFn = fn;
            },
          },
        },
      });
      await tapPromiseFn?.();

      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails the Next.js build when negative constraints are expired or bare pronouns violate strict check', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-fail-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig('2022-01-01'), null, 2)
      );

      expect(() =>
        withAgentLens(
          { reactStrictMode: true },
          {
            cwd: tmpDir,
            failOnExpiredConstraints: true,
            referenceDate: new Date('2026-12-08T00:00:00Z'),
            silent: true,
          }
        )
      ).toThrowError(AgentLensBuildError);

      // Also verify strictPronounChecks rejects bare pronouns in multi-sentence offerings
      resetNextPluginCache();
      const pronounConfig = createValidConfig('2028-12-31');
      pronounConfig.offerings[0]!.quotableSummary =
        'Garuda Velocity X9 is a carbon-plated marathon road racing shoe engineered for competitive pavement runners. It weighs 198 grams, includes a 40mm heel stack, and costs 249 USD across retail tiers.';
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(pronounConfig, null, 2)
      );

      expect(() =>
        withAgentLens(
          { reactStrictMode: true },
          {
            cwd: tmpDir,
            strictPronounChecks: true,
            silent: true,
          }
        )
      ).toThrowError(/Strict pronoun check failed/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('audits exported static Next.js HTML artifacts cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-out-'));
    try {
      const outDir = path.join(tmpDir, 'out');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'index.html'),
        '<!doctype html><html><body><main><h1>Garuda</h1><p>Garuda Velocity X9 costs $249 USD and weighs 198g for road running tracks across dry pavement races with certified carbon fiber plates.</p></main></body></html>'
      );

      const reports = auditNextBuildOutput({ cwd: tmpDir, threshold: 0 });
      expect(reports.length).toBe(1);
      expect(reports[0]?.file).toBe('out/index.html');
      expect(reports[0]?.report.sFetch).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
