import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

  it('audits exported static Next.js HTML artifacts cleanly with valid file:/// URIs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-out-'));
    try {
      const outDir = path.join(tmpDir, 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const htmlPath = path.join(outDir, 'index.html');
      fs.writeFileSync(
        htmlPath,
        '<!doctype html><html><body><main><h1>Garuda</h1><p>Garuda Velocity X9 costs $249 USD and weighs 198g for road running tracks across dry pavement races with certified carbon fiber plates.</p></main></body></html>'
      );

      const reports = auditNextBuildOutput({ cwd: tmpDir, threshold: 0 });
      expect(reports.length).toBe(1);
      expect(reports[0]?.file).toBe('out/index.html');
      expect(reports[0]?.report.sFetch).toBeGreaterThan(0);
      expect(reports[0]?.report.targetUrl).toBe(pathToFileURL(htmlPath).href);
      expect(reports[0]?.report.targetUrl).toMatch(/^file:\/\/\/(?!\/)/);
      expect(() => new URL(reports[0]!.report.targetUrl)).not.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves Promise<NextConfig> and async NextConfigFactory without stripping config properties', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-async-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig(), null, 2)
      );

      // 1. Direct Promise<NextConfig> input
      const wrappedPromise = withAgentLens(
        Promise.resolve({
          reactStrictMode: true,
          turbopack: { resolveExtensions: ['.ts', '.tsx'] },
        }),
        { cwd: tmpDir, silent: true }
      );
      const resolvedPromiseConfig = await wrappedPromise;
      expect(resolvedPromiseConfig.reactStrictMode).toBe(true);
      expect(resolvedPromiseConfig.turbopack).toEqual({ resolveExtensions: ['.ts', '.tsx'] });
      expect(typeof resolvedPromiseConfig.webpack).toBe('function');
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);

      // 2. Curried withAgentLens(opts)(asyncFactory)
      resetNextPluginCache();
      const outDir = path.join(tmpDir, 'out-factory');
      const wrappedFactory = withAgentLens({
        cwd: tmpDir,
        publicDir: 'public-factory',
        outDir,
        silent: true,
      })(async (phase, ctx) => ({
        images: { unoptimized: true },
        env: { PHASE: phase, HAS_DEFAULT: String(Boolean(ctx.defaultConfig)) },
      }));

      const factoryResult = await wrappedFactory('phase-production-build', {
        defaultConfig: { poweredByHeader: false },
      });
      expect(factoryResult.images).toEqual({ unoptimized: true });
      expect(factoryResult.env).toEqual({
        PHASE: 'phase-production-build',
        HAS_DEFAULT: 'true',
      });
      expect(factoryResult.turbopack).toEqual({});
      expect(fs.existsSync(path.join(tmpDir, 'public-factory', 'llms.txt'))).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'llms.txt'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports Next.js 16 Turbopack coexistence in auto mode and omits webpack in bundler: "turbopack" mode', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-turbopack-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig(), null, 2)
      );

      // Auto mode: populates turbopack alongside webpack for Next.js 16 compatibility
      // and deduplicates repeat in-process evaluations while distinguishing different outDir targets.
      const outA = path.join(tmpDir, 'out-a');
      const outB = path.join(tmpDir, 'out-b');
      const autoCfg1 = withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, outDir: outA, silent: true }
      );
      expect(autoCfg1.turbopack).toEqual({});
      expect(typeof autoCfg1.webpack).toBe('function');
      const llmsPath = path.join(tmpDir, 'public', 'llms.txt');
      const firstMtimeMs = fs.statSync(llmsPath).mtimeMs;

      // Repeating same cwd + configPath + outDir reuses in-process stamp cache without rewriting
      withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, outDir: outA, silent: true }
      );
      expect(fs.statSync(llmsPath).mtimeMs).toBe(firstMtimeMs);

      // Distinct outDir compiles into outB cleanly
      withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, outDir: outB, silent: true }
      );
      expect(fs.existsSync(path.join(outB, 'llms.txt'))).toBe(true);

      // Explicit turbopack mode: compiles eagerly and omits webpack injection
      resetNextPluginCache();
      const turboCfg = withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, publicDir: 'public-turbo', bundler: 'turbopack', silent: true }
      );
      expect(turboCfg.turbopack).toEqual({});
      expect(turboCfg.webpack).toBeUndefined();
      expect(fs.existsSync(path.join(tmpDir, 'public-turbo', 'llms.txt'))).toBe(true);
      expect(
        fs.existsSync(path.join(tmpDir, 'public-turbo', '.well-known', 'brand-facts.json'))
      ).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces runInDev: false via NODE_ENV when NEXT_PHASE is unset while compiling in production', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-next-dev-'));
    const prevPhase = process.env.NEXT_PHASE;
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'facts.config.json'),
        JSON.stringify(createValidConfig(), null, 2)
      );

      delete process.env.NEXT_PHASE;
      process.env.NODE_ENV = 'development';

      const devCfg = withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, runInDev: false, silent: true }
      );
      const devWebpackCfg: NextWebpackConfig = { plugins: [] };
      devCfg.webpack?.(devWebpackCfg, { isServer: false });
      expect(devWebpackCfg.plugins?.length).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(false);

      // Even if NODE_ENV=development, explicit phase-production-build must still compile
      const exportedFn = withAgentLens({ cwd: tmpDir, runInDev: false, silent: true });
      await exportedFn('phase-development-server', { defaultConfig: {} });
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(false);

      await exportedFn('phase-production-build', { defaultConfig: {} });
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);

      // And with NEXT_PHASE unset + NODE_ENV=production, runInDev: false compiles
      resetNextPluginCache();
      process.env.NODE_ENV = 'production';
      withAgentLens(
        { reactStrictMode: true },
        { cwd: tmpDir, publicDir: 'public-prod', runInDev: false, silent: true }
      );
      expect(fs.existsSync(path.join(tmpDir, 'public-prod', 'llms.txt'))).toBe(true);
    } finally {
      if (prevPhase === undefined) {
        delete process.env.NEXT_PHASE;
      } else {
        process.env.NEXT_PHASE = prevPhase;
      }
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
