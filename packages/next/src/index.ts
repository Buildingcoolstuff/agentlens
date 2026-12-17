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
import type { AgentLensReport } from '@agentlens/schema';
import {
  AgentLensBuildError,
  auditHtmlArtifact,
  validateAndCompileBuild,
  type AgentLensBuildOptions,
  type AgentLensBuildResult,
} from '@agentlens/core/build';

export { AgentLensBuildError, type AgentLensBuildOptions, type AgentLensBuildResult };

export interface AgentLensNextOptions extends AgentLensBuildOptions {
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
  'validateOnLoad',
  'runInDev',
  'threshold',
]);

// Cache compilation per config path & file mtime to deduplicate Next.js client/server/edge passes
const buildStampCache = new Map<string, number>();

function runOncePerConfigMtime(options: AgentLensNextOptions): AgentLensBuildResult {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const configPath = path.resolve(cwd, options.configPath ?? 'facts.config.json');
  const mtimeMs = fs.existsSync(configPath) ? fs.statSync(configPath).mtimeMs : -1;
  const cacheKey = `${cwd}::${configPath}::${options.publicDir ?? 'public'}::${options.outDir ?? ''}::${options.emitLlmsTxt ?? true}::${options.emitBrandFacts ?? true}::${options.emitComponents ?? false}::${options.failOnExpiredConstraints ?? true}::${options.failOnMissingConfig ?? false}::${options.strictPronounChecks ?? true}::${options.referenceDate?.getTime() ?? 'now'}`;

  if (buildStampCache.get(cacheKey) === mtimeMs && mtimeMs !== -1) {
    return {
      status: 'compiled',
      configPath,
      generatedFiles: [],
      pronounViolations: [],
      warnings: [],
    };
  }

  const result = validateAndCompileBuild(options);
  if (result.status === 'compiled') {
    buildStampCache.set(cacheKey, mtimeMs);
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
  return keys.every((k) => AGENTLENS_OPTION_KEYS.has(k as keyof AgentLensNextOptions));
}

function splitMixedConfig(input: Record<string, unknown>): {
  nextConfig: NextConfig;
  agentLensOptions: AgentLensNextOptions;
} {
  const nextConfig: NextConfig = {};
  const agentLensOptions: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (AGENTLENS_OPTION_KEYS.has(key as keyof AgentLensNextOptions)) {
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
  phase: string | undefined = process.env.NEXT_PHASE
): NextConfig {
  const shouldRunOnLoad = options.validateOnLoad !== false;
  const isDevPhase = phase === 'phase-development-server';

  if (shouldRunOnLoad && (!isDevPhase || options.runInDev !== false)) {
    runOncePerConfigMtime(options);
  }

  const userWebpack = baseConfig.webpack;

  return {
    ...baseConfig,
    webpack(webpackConfig: NextWebpackConfig, context: NextWebpackContext): NextWebpackConfig {
      if (!context.dev || options.runInDev !== false) {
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
    },
  };
}

export interface AgentLensWrappedExport {
  (
    nextConfigOrPhase?: NextConfig | NextConfigFactory | string,
    context?: { defaultConfig?: NextConfig }
  ): NextConfig | NextConfigFactory | Promise<NextConfig>;
}

/**
 * Wraps Next.js configuration with deterministic AgentLens GEO validation and compilation.
 *
 * Supports:
 *  - `withAgentLens({ failOnExpiredConstraints: true, emitLlmsTxt: true, strictPronounChecks: true })`
 *  - `withAgentLens(nextConfig, options)`
 *  - `withAgentLens(options)(nextConfig)`
 */
export function withAgentLens(
  configOrOptions?: NextConfig | NextConfigFactory | AgentLensNextOptions
): AgentLensWrappedExport;
export function withAgentLens(
  nextConfig: NextConfig,
  options?: AgentLensNextOptions
): NextConfig;
export function withAgentLens(
  nextConfigFactory: NextConfigFactory,
  options?: AgentLensNextOptions
): NextConfigFactory;
export function withAgentLens(
  firstArg?: NextConfig | NextConfigFactory | AgentLensNextOptions,
  secondArg?: AgentLensNextOptions
): NextConfig | NextConfigFactory | AgentLensWrappedExport {
  // Form A: Explicit 2 arguments -> withAgentLens(nextConfig, options)
  if (secondArg !== undefined) {
    if (typeof firstArg === 'function') {
      const factory = firstArg as NextConfigFactory;
      return async (phase: string, ctx: { defaultConfig?: NextConfig }) => {
        const resolved = await factory(phase, ctx);
        return enhanceNextConfig(resolved, secondArg, phase);
      };
    }
    const { nextConfig } = splitMixedConfig((firstArg ?? {}) as Record<string, unknown>);
    return enhanceNextConfig(nextConfig, secondArg);
  }

  // Form B: Functional Next config -> withAgentLens((phase, ctx) => nextConfig)
  if (typeof firstArg === 'function') {
    const factory = firstArg as NextConfigFactory;
    return async (phase: string, ctx: { defaultConfig?: NextConfig }) => {
      const resolved = await factory(phase, ctx);
      return enhanceNextConfig(resolved, {}, phase);
    };
  }

  const rawObj = (firstArg ?? {}) as Record<string, unknown>;

  // Form C: Only AgentLens options provided -> supports BOTH `export default withAgentLens(opts)`
  // (where Next.js invokes it as fn(phase, { defaultConfig })) AND curried `withAgentLens(opts)(nextConfig | factory)`
  if (isAgentLensOptionsOnly(rawObj) || Object.keys(rawObj).length === 0) {
    const agentLensOpts = rawObj as AgentLensNextOptions;
    return function agentLensNextWrapper(
      nextConfigOrPhase?: NextConfig | NextConfigFactory | string,
      ctx?: { defaultConfig?: NextConfig }
    ): NextConfig | NextConfigFactory | Promise<NextConfig> {
      if (typeof nextConfigOrPhase === 'string') {
        const defaultConfig = ctx?.defaultConfig ?? {};
        const isDev = nextConfigOrPhase === 'phase-development-server';
        const effectiveOpts: AgentLensNextOptions = {
          ...agentLensOpts,
          validateOnLoad: isDev && agentLensOpts.runInDev === false ? false : agentLensOpts.validateOnLoad,
        };
        return enhanceNextConfig(defaultConfig, effectiveOpts, nextConfigOrPhase);
      }
      if (typeof nextConfigOrPhase === 'function') {
        const factory = nextConfigOrPhase as NextConfigFactory;
        return async (phase: string, callCtx: { defaultConfig?: NextConfig }) => {
          const isDev = phase === 'phase-development-server';
          const effectiveOpts: AgentLensNextOptions = {
            ...agentLensOpts,
            validateOnLoad: isDev && agentLensOpts.runInDev === false ? false : agentLensOpts.validateOnLoad,
          };
          const resolved = await factory(phase, callCtx ?? {});
          return enhanceNextConfig(resolved, effectiveOpts, phase);
        };
      }
      return enhanceNextConfig((nextConfigOrPhase ?? {}) as NextConfig, agentLensOpts);
    };
  }

  // Form D: Single object containing NextConfig (or mixed NextConfig + AgentLens options)
  const { nextConfig, agentLensOptions } = splitMixedConfig(rawObj);
  return enhanceNextConfig(nextConfig, agentLensOptions);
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
    const audit = auditHtmlArtifact(html, `file://${htmlFile.replace(/\\/g, '/')}`, {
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
