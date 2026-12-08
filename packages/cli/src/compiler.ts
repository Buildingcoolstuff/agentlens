/**
 * AgentLens Build Compiler (compiler.ts)
 *
 * Re-exports pure generators and delegates compilation to @agentlens/core/build
 * so CLI and framework plugins share a single deterministic implementation.
 */

import type { FactsConfig } from '@agentlens/schema';
import {
  generateFrameworkComponents,
  generateJsonLdGraph,
  generateLlmsTxt,
} from '@agentlens/core';
import {
  compileFactsArtifacts,
  getDeterministicGitTimestamp,
  type CompileResult,
} from '@agentlens/core/build';

export {
  generateLlmsTxt,
  generateJsonLdGraph,
  generateFrameworkComponents,
  getDeterministicGitTimestamp,
  type CompileResult,
};

/**
 * Main CLI compilation runner (always emits framework components).
 */
export function runCompile(
  config: FactsConfig,
  baseDir: string = process.cwd()
): CompileResult {
  return compileFactsArtifacts(config, {
    baseDir,
    emitLlmsTxt: true,
    emitBrandFacts: true,
    emitComponents: true,
  });
}
