/**
 * AgentLens Vite & Rollup Build Plugin (@agentlens/vite)
 *
 * Compatible with Vite SPAs, Astro, Nuxt, SvelteKit, and SolidStart.
 * Validates facts.config.json, fails builds on expired constraints or bare pronouns,
 * serves live /llms.txt & /.well-known/brand-facts.json in dev, and compiles artifacts on build.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';
import {
  generateJsonLdGraph,
  generateLlmsTxt,
} from '@agentlens/core';
import {
  AgentLensBuildError,
  auditHtmlArtifact,
  compileFactsArtifacts,
  validateAndCompileBuild,
  type AgentLensBuildOptions,
  type AgentLensBuildResult,
} from '@agentlens/core/build';

export { AgentLensBuildError, type AgentLensBuildOptions, type AgentLensBuildResult };

export interface AgentLensViteOptions extends AgentLensBuildOptions {
  /** Run deterministic HTML audit on emitted build HTML artifacts during closeBundle (default: false) */
  auditBuildOutput?: boolean;
  /** Minimum S_fetch threshold when auditBuildOutput is true (default: 80) */
  threshold?: number;
  /** Fail the Vite build if emitted HTML scores below threshold or triggers bare pronouns (default: false) */
  failOnThreshold?: boolean;
  /** Callback invoked with post-build HTML audit reports */
  onAuditReport?: (results: Array<{ file: string; report: AgentLensReport; passed: boolean }>) => void;
}

function buildLlmsFullPayload(config: FactsConfig, timestamp: string): string {
  const base = generateLlmsTxt(config, timestamp).trimEnd();
  const graph = generateJsonLdGraph(config, timestamp);
  return `${base}\n\n## Canonical JSON-LD Graph\n\`\`\`json\n${JSON.stringify(graph, null, 2)}\n\`\`\`\n`;
}

function collectHtmlFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectHtmlFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Vite plugin for deterministic GEO readiness validation & compilation.
 */
export function agentlens(options: AgentLensViteOptions = {}): Plugin {
  let resolvedRoot = options.cwd ?? process.cwd();
  let resolvedPublicDir: string | false = options.publicDir ?? path.join(resolvedRoot, 'public');
  let resolvedOutDir = options.outDir ?? path.join(resolvedRoot, 'dist');
  let isBuildCommand = false;
  let lastBuildResult: AgentLensBuildResult | null = null;
  let lastConfigError: { code: string; message: string; details: string[] } | null = null;

  return {
    name: 'vite-plugin-agentlens',

    configResolved(config: ResolvedConfig) {
      resolvedRoot = options.cwd ? path.resolve(options.cwd) : config.root;
      if (options.publicDir !== undefined) {
        resolvedPublicDir = options.publicDir;
      } else if (typeof config.publicDir === 'string' && config.publicDir.length > 0) {
        resolvedPublicDir = config.publicDir;
      } else {
        resolvedPublicDir = false;
      }
      resolvedOutDir = options.outDir
        ? path.resolve(resolvedRoot, options.outDir)
        : path.resolve(config.root, config.build.outDir);
      isBuildCommand = config.command === 'build';
    },

    buildStart() {
      const targetPublicDir =
        typeof resolvedPublicDir === 'string' ? resolvedPublicDir : undefined;

      // In vite build, validate and compile static artifacts to public/ / outDir.
      // In vite dev (serve), validate in-memory only so dev startup never leaves stale files in public/.
      if (isBuildCommand) {
        lastConfigError = null;
        lastBuildResult = validateAndCompileBuild({
          ...options,
          cwd: resolvedRoot,
          publicDir: targetPublicDir ?? resolvedOutDir,
          emitLlmsTxt: targetPublicDir ? (options.emitLlmsTxt ?? true) : false,
          emitBrandFacts: targetPublicDir ? (options.emitBrandFacts ?? true) : false,
          emitComponents: options.emitComponents ?? false,
        });

        if (!options.silent) {
          if (lastBuildResult.status === 'compiled') {
            this.info(
              `Compiled ${lastBuildResult.generatedFiles.length} AgentLens GEO artifact(s).`
            );
          } else {
            for (const warn of lastBuildResult.warnings) {
              this.warn(warn);
            }
          }
        }
        return;
      }

      try {
        lastBuildResult = validateAndCompileBuild({
          ...options,
          cwd: resolvedRoot,
          emitLlmsTxt: false,
          emitBrandFacts: false,
          emitComponents: false,
        });
        lastConfigError = null;
        if (!options.silent && lastBuildResult.warnings.length > 0) {
          for (const warn of lastBuildResult.warnings) {
            this.warn(warn);
          }
        }
      } catch (err) {
        lastBuildResult = null;
        const message = err instanceof Error ? err.message : String(err);
        lastConfigError = {
          code: err instanceof AgentLensBuildError ? err.code : 'CONFIG_ERROR',
          message,
          details: err instanceof AgentLensBuildError ? err.details : [],
        };
        if (!options.silent) {
          this.warn(`[agentlens/vite] ${message}`);
        }
      }
    },

    configureServer(server: ViteDevServer) {
      const configFile = path.resolve(
        resolvedRoot,
        options.configPath ?? 'facts.config.json'
      );
      server.watcher.add(configFile);

      const refreshDevConfig = (): void => {
        try {
          lastBuildResult = validateAndCompileBuild({
            ...options,
            cwd: resolvedRoot,
            failOnMissingConfig: true,
            emitLlmsTxt: false,
            emitBrandFacts: false,
            emitComponents: false,
          });
          lastConfigError = null;
        } catch (err) {
          // Clear cached config so dev middleware immediately surfaces HTTP 500 instead of stale artifacts
          lastBuildResult = null;
          const message = err instanceof Error ? err.message : String(err);
          lastConfigError = {
            code: err instanceof AgentLensBuildError ? err.code : 'CONFIG_ERROR',
            message,
            details: err instanceof AgentLensBuildError ? err.details : [],
          };
          server.config.logger.error(`[agentlens/vite] ${message}`);
        }
      };

      for (const eventName of ['change', 'add', 'unlink'] as const) {
        server.watcher.on(eventName, (changedPath: string) => {
          if (path.resolve(changedPath) === configFile) {
            refreshDevConfig();
          }
        });
      }

      server.middlewares.use(
        (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
          const urlPath = req.url?.split('?')[0];
          const wantsLlmsTxt = urlPath === '/llms.txt' && (options.emitLlmsTxt ?? true);
          const wantsLlmsFullTxt = urlPath === '/llms-full.txt' && (options.emitLlmsTxt ?? true);
          const wantsBrandFacts =
            urlPath === '/.well-known/brand-facts.json' && (options.emitBrandFacts ?? true);

          if (!wantsLlmsTxt && !wantsLlmsFullTxt && !wantsBrandFacts) {
            next();
            return;
          }

          // Always re-evaluate facts.config.json live on virtualized AgentLens dev routes
          // and NEVER call next() so stale files in public/ cannot mask config errors.
          try {
            const liveResult = validateAndCompileBuild({
              ...options,
              cwd: resolvedRoot,
              failOnMissingConfig: true,
              emitLlmsTxt: false,
              emitBrandFacts: false,
              emitComponents: false,
            });
            lastBuildResult = liveResult;
            lastConfigError = null;

            const config = liveResult.config!;
            const timestamp = liveResult.gitTimestamp ?? new Date().toISOString();
            res.setHeader('Cache-Control', 'no-store');

            if (wantsLlmsTxt) {
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.end(generateLlmsTxt(config, timestamp));
              return;
            }
            if (wantsLlmsFullTxt) {
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.end(buildLlmsFullPayload(config, timestamp));
              return;
            }
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify(
                {
                  ...config,
                  compiledAt: timestamp,
                  jsonLd: generateJsonLdGraph(config, timestamp),
                },
                null,
                2
              )
            );
          } catch (err) {
            lastBuildResult = null;
            const message = err instanceof Error ? err.message : String(err);
            const code = err instanceof AgentLensBuildError ? err.code : 'CONFIG_ERROR';
            const details = err instanceof AgentLensBuildError ? err.details : [];
            lastConfigError = { code, message, details };

            res.statusCode = 500;
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify(
                {
                  error: `[agentlens/vite] Failed to load or validate facts.config.json: ${message}`,
                  code,
                  configPath: configFile,
                  details,
                },
                null,
                2
              )
            );
          }
        }
      );
    },

    closeBundle() {
      if (!isBuildCommand) return;

      // Keep reference used for build state without triggering unused variable lint/TS warnings
      void lastConfigError;

      // Guarantee compiled artifacts exist inside outDir even when publicDir is disabled (without creating public/)
      if (lastBuildResult?.status === 'compiled' && lastBuildResult.config) {
        const emitLlms = options.emitLlmsTxt ?? true;
        const emitFacts = options.emitBrandFacts ?? true;
        const outLlms = path.join(resolvedOutDir, 'llms.txt');
        const outFacts = path.join(resolvedOutDir, '.well-known', 'brand-facts.json');

        if ((emitLlms && !fs.existsSync(outLlms)) || (emitFacts && !fs.existsSync(outFacts))) {
          compileFactsArtifacts(lastBuildResult.config, {
            baseDir: resolvedRoot,
            publicDir:
              typeof resolvedPublicDir === 'string'
                ? resolvedPublicDir
                : resolvedOutDir,
            outDir: typeof resolvedPublicDir === 'string' ? resolvedOutDir : undefined,
            emitLlmsTxt: emitLlms,
            emitBrandFacts: emitFacts,
            emitComponents: false,
            timestamp: lastBuildResult.gitTimestamp,
          });
        }
      }

      if (options.auditBuildOutput && fs.existsSync(resolvedOutDir)) {
        const htmlFiles = collectHtmlFiles(resolvedOutDir);
        const auditResults: Array<{
          file: string;
          report: AgentLensReport;
          passed: boolean;
        }> = [];

        for (const htmlFile of htmlFiles) {
          const html = fs.readFileSync(htmlFile, 'utf8');
          const res = auditHtmlArtifact(
            html,
            pathToFileURL(htmlFile).href,
            {
              config: lastBuildResult?.config,
              strictPronounChecks: options.strictPronounChecks ?? true,
              threshold: options.threshold ?? 80,
            }
          );

          auditResults.push({
            file: path.relative(resolvedOutDir, htmlFile).replace(/\\/g, '/'),
            report: res.report,
            passed: res.passed,
          });
        }

        if (options.onAuditReport) {
          options.onAuditReport(auditResults);
        }

        const failures = auditResults.filter((r) => !r.passed);
        if (failures.length > 0 && options.failOnThreshold) {
          const details = failures.map(
            (f) => `${f.file}: S_fetch=${f.report.sFetch}/100`
          );
          throw new AgentLensBuildError(
            'BUILD_AUDIT_FAILED',
            `[AgentLens Vite] Post-build GEO audit failed for ${failures.length} HTML output(s): ${details.join(', ')}`,
            details
          );
        }
      }
    },
  };
}

export const agentlensPlugin = agentlens;
export default agentlens;
