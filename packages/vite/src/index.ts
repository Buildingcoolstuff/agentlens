/**
 * AgentLens Vite & Rollup Build Plugin (@agentlens/vite)
 *
 * Compatible with Vite SPAs, Astro, Nuxt, SvelteKit, and SolidStart.
 * Validates facts.config.json, fails builds on expired constraints or bare pronouns,
 * serves live /llms.txt & /.well-known/brand-facts.json in dev, and compiles artifacts on build.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import type { AgentLensReport } from '@agentlens/schema';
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
    },

    configureServer(server: ViteDevServer) {
      const configFile = path.resolve(
        resolvedRoot,
        options.configPath ?? 'facts.config.json'
      );
      server.watcher.add(configFile);

      server.watcher.on('change', (changedPath: string) => {
        if (path.resolve(changedPath) === configFile) {
          try {
            const targetPublicDir =
              typeof resolvedPublicDir === 'string' ? resolvedPublicDir : undefined;
            lastBuildResult = validateAndCompileBuild({
              ...options,
              cwd: resolvedRoot,
              publicDir: targetPublicDir ?? resolvedOutDir,
              emitLlmsTxt: targetPublicDir ? (options.emitLlmsTxt ?? true) : false,
              emitBrandFacts: targetPublicDir ? (options.emitBrandFacts ?? true) : false,
            });
          } catch (err) {
            // Invalidate cached result on config error so dev middleware does not serve stale facts
            lastBuildResult = null;
            server.config.logger.error(
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      });

      server.middlewares.use(
        (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
        const urlPath = req.url?.split('?')[0];
        if (urlPath === '/llms.txt' && (options.emitLlmsTxt ?? true)) {
          if (lastBuildResult?.llmsTxtPath && fs.existsSync(lastBuildResult.llmsTxtPath)) {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(fs.readFileSync(lastBuildResult.llmsTxtPath, 'utf8'));
            return;
          }
          if (lastBuildResult?.config && resolvedPublicDir === false) {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(generateLlmsTxt(lastBuildResult.config, lastBuildResult.gitTimestamp ?? new Date().toISOString()));
            return;
          }
        }
        if (urlPath === '/.well-known/brand-facts.json' && (options.emitBrandFacts ?? true)) {
          if (lastBuildResult?.brandFactsPath && fs.existsSync(lastBuildResult.brandFactsPath)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(fs.readFileSync(lastBuildResult.brandFactsPath, 'utf8'));
            return;
          }
          if (lastBuildResult?.config && resolvedPublicDir === false) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify(
                { ...lastBuildResult.config, compiledAt: lastBuildResult.gitTimestamp ?? new Date().toISOString(), jsonLd: generateJsonLdGraph(lastBuildResult.config, lastBuildResult.gitTimestamp ?? new Date().toISOString()) },
                null,
                2
              )
            );
            return;
          }
        }
        next();
      });
    },

    closeBundle() {
      if (!isBuildCommand) return;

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
            `file://${htmlFile.replace(/\\/g, '/')}`,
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
