/**
 * AgentLens Next.js Build Plugin (@agentlens/next)
 *
 * Hooks into Next.js Webpack & Turbopack builds to:
 *  - Validate facts.config.json against @agentlens/schema
 *  - Compile public/.well-known/brand-facts.json and public/llms.txt
 *  - Fail builds cleanly when negative constraints expire (reviewBy < now)
 *  - Enforce strict bare-pronoun RAG fragmentation checks
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentLensReport } from '@agentlens/schema';
import {
  AgentLensBuildError,
  auditHtmlArtifact,
  validateAndCompileBuild,
  type AgentLensBuildOptions,
  type AgentLensBuildResult,
} from '@agentlens/core/build';

export { AgentLensBuildError, type AgentLensBuildOptions, type AgentLensBuildResult };

export type AgentLensNextBundler = 'auto' | 'turbopack' | 'webpack';

export interface AgentLensNextOptions extends AgentLensBuildOptions {
  /** Bundler integration mode ('auto' | 'turbopack' | 'webpack'; default: 'auto') */
  bundler?: AgentLensNextBundler;
  /** Run validation & compilation eagerly when next.config loads (supports Turbopack; default: true) */
  validateOnLoad?: boolean;
  /** Run inside Next.js dev server phase (default: true) */
  runInDev?: boolean;
  /** Minimum S_fetch threshold when calling auditNextBuildOutput (default: 80) */
  threshold?: number;
}

export interface WebpackCompilerLike {
  hooks?: {
    beforeCompile?: {
      tapPromise: (
        name: string,
        fn: () => Promise<void>
      ) => void;
    };
  };
}

export interface NextWebpackConfig {
  plugins?: Array<{ apply?: (compiler: WebpackCompilerLike) => void }>;
  [key: string]: unknown;
}

export interface NextWebpackContext {
  dev?: boolean;
  isServer?: boolean;
  buildId?: string;
  defaultLoaders?: Record<string, unknown>;
  webpack?: unknown;
}

export interface NextConfig {
  webpack?: (config: NextWebpackConfig, context: NextWebpackContext) => NextWebpackConfig;
  turbopack?: Record<string, unknown>;
  [key: string]: unknown;
}

export type NextConfigFactory = (
  phase: string,
  context: { defaultConfig?: NextConfig }
) => NextConfig | Promise<NextConfig>;

const AGENTLENS_OPTION_KEYS = new Set<keyof AgentLensNextOptions>([
  'cwd',
  'configPath',
  'publicDir',
  'outDir',
  'failOnExpiredConstraints',
  'failOnMissingConfig',
  'emitLlmsTxt',
  'emitBrandFacts',
  'emitComponents',
  'strictPronounChecks',
  'referenceDate',
  'silent',
  'bundler',
  'validateOnLoad',
  'runInDev',
  'threshold',
]);

interface CachedBuildEntry {
  mtimeMs: number;
  result: AgentLensBuildResult;
}

// Cache compilation per config path, output dirs, and mtime to deduplicate multi-load Next.js passes
const buildStampCache = new Map<string, CachedBuildEntry>();

function isPromiseLike<T = unknown>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isNextDevMode(phase?: string): boolean {
  const effectivePhase = phase ?? process.env.NEXT_PHASE;
  if (effectivePhase) {
    return effectivePhase === 'phase-development-server';
  }
  return process.env.NODE_ENV === 'development';
}

function expectedOutputsExist(options: AgentLensNextOptions, cwd: string): boolean {
  const emitLlms = options.emitLlmsTxt ?? true;
  const emitBrandFacts = options.emitBrandFacts ?? true;
  const publicDir = options.publicDir
    ? path.resolve(cwd, options.publicDir)
    : path.join(cwd, 'public');

  if (emitLlms && !fs.existsSync(path.join(publicDir, 'llms.txt'))) {
    return false;
  }
  if (emitBrandFacts && !fs.existsSync(path.join(publicDir, '.well-known', 'brand-facts.json'))) {
    return false;
  }

  if (options.outDir) {
    const outDir = path.resolve(cwd, options.outDir);
    if (emitLlms && !fs.existsSync(path.join(outDir, 'llms.txt'))) {
      return false;
    }
    if (emitBrandFacts && !fs.existsSync(path.join(outDir, '.well-known', 'brand-facts.json'))) {
      return false;
    }
  }

  return true;
}

function runOncePerConfigMtime(options: AgentLensNextOptions): AgentLensBuildResult {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const configPath = path.resolve(cwd, options.configPath ?? 'facts.config.json');
  const mtimeMs = fs.existsSync(configPath) ? fs.statSync(configPath).mtimeMs : -1;
  const cacheKey = `${cwd}::${configPath}::${options.publicDir ?? 'public'}::${options.outDir ?? ''}::${options.emitLlmsTxt ?? true}::${options.emitBrandFacts ?? true}::${options.emitComponents ?? false}::${options.failOnExpiredConstraints ?? true}::${options.failOnMissingConfig ?? false}::${options.strictPronounChecks ?? true}::${options.referenceDate?.getTime() ?? 'now'}`;

  const cached = buildStampCache.get(cacheKey);
  if (cached && cached.mtimeMs === mtimeMs && mtimeMs !== -1 && expectedOutputsExist(options, cwd)) {
    return {
      ...cached.result,
      generatedFiles: [],
      warnings: [],
    };
  }

  const result = validateAndCompileBuild(options);
  if (result.status === 'compiled') {
    buildStampCache.set(cacheKey, { mtimeMs, result });
    if (!options.silent) {
      console.log(
        `[AgentLens Next] Compiled ${result.generatedFiles.length} GEO artifact(s) from ${path.relative(cwd, result.configPath) || 'facts.config.json'}`
      );
    }
  } else if (!options.silent && result.warnings.length > 0) {
    for (const warning of result.warnings) {
      console.warn(warning);
    }
  }

  return result;
}

/**
 * Reset internal deduplication cache (useful in tests).
 */
export function resetNextPluginCache(): void {
  buildStampCache.clear();
}

/**
 * Webpack 5 compatible plugin attached inside Next.js webpack() hook.
 */
export class AgentLensWebpackPlugin {
  private readonly options: AgentLensNextOptions;

  constructor(options: AgentLensNextOptions = {}) {
    this.options = options;
  }

  apply(compiler: WebpackCompilerLike): void {
    if (!compiler.hooks?.beforeCompile) return;

    compiler.hooks.beforeCompile.tapPromise('AgentLensNextPlugin', async () => {
      runOncePerConfigMtime(this.options);
    });
  }
}

function isAgentLensOptionsOnly(obj: Record<string, unknown>): boolean {
  const keys = Object.keys(obj);
  if (keys.length === 0) return false;
  return keys.every((k) => AGENTLENS_OPTION_KEYS.has(keyAsOption(k)));
}

function keyAsOption(key: string): keyof AgentLensNextOptions {
  return key as keyof AgentLensNextOptions;
}

function splitMixedConfig(input: Record<string, unknown>): {
  nextConfig: NextConfig;
  agentLensOptions: AgentLensNextOptions;
} {
  const nextConfig: NextConfig = {};
  const agentLensOptions: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (AGENTLENS_OPTION_KEYS.has(keyAsOption(key))) {
      agentLensOptions[key] = value;
    } else {
      nextConfig[key] = value;
    }
  }

  return {
    nextConfig,
    agentLensOptions: agentLensOptions as AgentLensNextOptions,
  };
}

function enhanceNextConfig(
  baseConfig: NextConfig,
  options: AgentLensNextOptions,
  phase?: string
): NextConfig {
  const devMode = isNextDevMode(phase);
  const allowedInCurrentMode = !devMode || options.runInDev !== false;
  const bundlerMode: AgentLensNextBundler = options.bundler ?? 'auto';
  const shouldRunOnLoad = options.validateOnLoad !== false && allowedInCurrentMode;

  if (shouldRunOnLoad) {
    runOncePerConfigMtime(options);
  }

  const nextConfigOut: NextConfig = {
    ...baseConfig,
  };

  if (bundlerMode !== 'webpack') {
    // Preserve or initialize turbopack config so Next.js 16+ accepts webpack coexistence cleanly
    nextConfigOut.turbopack = { ...(baseConfig.turbopack ?? {}) };
  }

  if (bundlerMode === 'turbopack') {
    return nextConfigOut;
  }

  const userWebpack = baseConfig.webpack;
  nextConfigOut.webpack = (
    webpackConfig: NextWebpackConfig,
    context: NextWebpackContext
  ): NextWebpackConfig => {
    const inDev = context.dev ?? devMode;
    if (!inDev || options.runInDev !== false) {
      if (!context.isServer) {
        webpackConfig.plugins = webpackConfig.plugins ?? [];
        webpackConfig.plugins.push(new AgentLensWebpackPlugin(options));
      } else {
        // Run validation early even on server pass in case client is skipped
        runOncePerConfigMtime(options);
      }
    }

    if (typeof userWebpack === 'function') {
      return userWebpack(webpackConfig, context);
    }
    return webpackConfig;
  };

  return nextConfigOut;
}

function resolveMixedAndEnhance(
  rawConfig: unknown,
  explicitOptions: AgentLensNextOptions = {},
  phase?: string
): NextConfig {
  const configRecord =
    rawConfig && typeof rawConfig === 'object' ? (rawConfig as Record<string, unknown>) : {};
  const { nextConfig, agentLensOptions } = splitMixedConfig(configRecord);
  return enhanceNextConfig(nextConfig, { ...agentLensOptions, ...explicitOptions }, phase);
}

export interface AgentLensWrappedExport {
  (phase: string, context?: { defaultConfig?: NextConfig }): NextConfig | Promise<NextConfig>;
  (nextConfigPromise: Promise<NextConfig>): Promise<NextConfig>;
  (nextConfigFactory: NextConfigFactory): NextConfigFactory;
  (nextConfig?: NextConfig): NextConfig;
  (
    nextConfigOrPhase?: NextConfig | Promise<NextConfig> | NextConfigFactory | string,
    context?: { defaultConfig?: NextConfig }
  ): NextConfig | NextConfigFactory | Promise<NextConfig>;
}

/**
 * Wraps Next.js configuration with deterministic AgentLens GEO validation and compilation.
 *
 * Supports:
 *  - `withAgentLens({ failOnExpiredConstraints: true, emitLlmsTxt: true, strictPronounChecks: true })`
 *  - `withAgentLens(nextConfig, options)`
 *  - `withAgentLens(Promise.resolve(nextConfig), options)`
 *  - `withAgentLens(async (phase, ctx) => nextConfig, options)`
 *  - `withAgentLens(options)(nextConfig | Promise<NextConfig> | factory)`
 */
export function withAgentLens(
  nextConfigPromise: Promise<NextConfig>,
  options?: AgentLensNextOptions
): Promise<NextConfig>;
export function withAgentLens(
  nextConfigFactory: NextConfigFactory,
  options?: AgentLensNextOptions
): NextConfigFactory;
export function withAgentLens(
  nextConfig: NextConfig,
  options: AgentLensNextOptions
): NextConfig;
export function withAgentLens(
  configOrOptions?: NextConfig | NextConfigFactory | Promise<NextConfig> | AgentLensNextOptions
): AgentLensWrappedExport;
export function withAgentLens(
  firstArg?: NextConfig | NextConfigFactory | Promise<NextConfig> | AgentLensNextOptions,
  secondArg?: AgentLensNextOptions
): NextConfig | Promise<NextConfig> | NextConfigFactory | AgentLensWrappedExport {
  // Form A: Explicit 2 arguments -> withAgentLens(nextConfig | Promise | factory, options)
  if (secondArg !== undefined) {
    if (typeof firstArg === 'function') {
      const factory = firstArg as NextConfigFactory;
      return async (phase: string, ctx: { defaultConfig?: NextConfig }) => {
        const resolved = await factory(phase, ctx ?? {});
        return resolveMixedAndEnhance(resolved, secondArg, phase);
      };
    }
    if (isPromiseLike<NextConfig>(firstArg)) {
      return Promise.resolve(firstArg).then((resolved) =>
        resolveMixedAndEnhance(resolved, secondArg)
      );
    }
    return resolveMixedAndEnhance(firstArg, secondArg);
  }

  // Form B: Functional Next config -> withAgentLens((phase, ctx) => nextConfig | Promise<NextConfig>)
  if (typeof firstArg === 'function') {
    const factory = firstArg as NextConfigFactory;
    return async (phase: string, ctx: { defaultConfig?: NextConfig }) => {
      const resolved = await factory(phase, ctx ?? {});
      return resolveMixedAndEnhance(resolved, {}, phase);
    };
  }

  // Form C0: Promise<NextConfig> -> withAgentLens(asyncConfigPromise)
  if (isPromiseLike<NextConfig>(firstArg)) {
    return Promise.resolve(firstArg).then((resolved) => resolveMixedAndEnhance(resolved, {}));
  }

  const rawObj = (firstArg && typeof firstArg === 'object' ? firstArg : {}) as Record<
    string,
    unknown
  >;

  // Form C: Only AgentLens options provided -> supports BOTH `export default withAgentLens(opts)`
  // (where Next.js invokes it as fn(phase, { defaultConfig })) AND curried `withAgentLens(opts)(nextConfig | Promise | factory)`
  if (isAgentLensOptionsOnly(rawObj) || Object.keys(rawObj).length === 0) {
    const agentLensOpts = rawObj as AgentLensNextOptions;
    function agentLensNextWrapper(
      phase: string,
      context?: { defaultConfig?: NextConfig }
    ): NextConfig | Promise<NextConfig>;
    function agentLensNextWrapper(nextConfigPromise: Promise<NextConfig>): Promise<NextConfig>;
    function agentLensNextWrapper(nextConfigFactory: NextConfigFactory): NextConfigFactory;
    function agentLensNextWrapper(nextConfig?: NextConfig): NextConfig;
    function agentLensNextWrapper(
      nextConfigOrPhase?: NextConfig | Promise<NextConfig> | NextConfigFactory | string,
      context?: { defaultConfig?: NextConfig }
    ): NextConfig | NextConfigFactory | Promise<NextConfig>;
    function agentLensNextWrapper(
      nextConfigOrPhase?: NextConfig | Promise<NextConfig> | NextConfigFactory | string,
      ctx?: { defaultConfig?: NextConfig }
    ): NextConfig | NextConfigFactory | Promise<NextConfig> {
      if (typeof nextConfigOrPhase === 'string') {
        const defaultConfig = ctx?.defaultConfig ?? {};
        return enhanceNextConfig(defaultConfig, agentLensOpts, nextConfigOrPhase);
      }
      if (typeof nextConfigOrPhase === 'function') {
        const factory = nextConfigOrPhase as NextConfigFactory;
        return async (phase: string, callCtx: { defaultConfig?: NextConfig }) => {
          const resolved = await factory(phase, callCtx ?? {});
          return resolveMixedAndEnhance(resolved, agentLensOpts, phase);
        };
      }
      if (isPromiseLike<NextConfig>(nextConfigOrPhase)) {
        return Promise.resolve(nextConfigOrPhase).then((resolved) =>
          resolveMixedAndEnhance(resolved, agentLensOpts)
        );
      }
      return resolveMixedAndEnhance(nextConfigOrPhase ?? {}, agentLensOpts);
    }
    return agentLensNextWrapper;
  }

  // Form D: Single object containing NextConfig (or mixed NextConfig + AgentLens options)
  return resolveMixedAndEnhance(rawObj, {});
}

/**
 * Programmatic helper to execute AgentLens build validation & compilation directly.
 */
export function runAgentLensNextBuild(
  options: AgentLensNextOptions = {}
): AgentLensBuildResult {
  return validateAndCompileBuild(options);
}

/**
 * Audits exported Next.js static HTML output directory (e.g. `out/`).
 */
export function auditNextBuildOutput(options: {
  cwd?: string;
  outDir?: string;
  threshold?: number;
  strictPronounChecks?: boolean;
} = {}): Array<{ file: string; report: AgentLensReport; passed: boolean }> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const outDir = path.resolve(cwd, options.outDir ?? 'out');
  const results: Array<{ file: string; report: AgentLensReport; passed: boolean }> = [];

  if (!fs.existsSync(outDir)) {
    return results;
  }

  const walkHtml = (dir: string): string[] => {
    const found: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        found.push(...walkHtml(fullPath));
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        found.push(fullPath);
      }
    }
    return found;
  };

  for (const htmlFile of walkHtml(outDir)) {
    const html = fs.readFileSync(htmlFile, 'utf8');
    const audit = auditHtmlArtifact(html, pathToFileURL(htmlFile).href, {
      threshold: options.threshold,
      strictPronounChecks: options.strictPronounChecks,
    });
    results.push({
      file: path.relative(cwd, htmlFile).replace(/\\/g, '/'),
      report: audit.report,
      passed: audit.passed,
    });
  }

  return results;
}

export default withAgentLens;
