/**
 * Node.js Build-Time Compiler & Validator Engine (@agentlens/core/build)
 *
 * Shared engine powering @agentlens/next, @agentlens/vite, and agentlens CLI.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  FactsConfigSchema,
  type AgentLensReport,
  type FactsConfig,
  type NcsAuditSummary,
} from '@agentlens/schema';
import {
  generateFrameworkComponents,
  generateJsonLdGraph,
  generateLlmsTxt,
} from './compiler.js';
import { auditNcsConstraints } from './ncs.js';
import { findBarePronounSentences } from './quotability.js';
import { auditAndScore } from './scorer.js';

export * from './node-security.js';
export interface CompileResult {
  brandFactsPath: string;
  llmsTxtPath: string;
  generatedFiles: string[];
  gitTimestamp: string;
}

export interface CompileArtifactsOptions {
  baseDir?: string;
  publicDir?: string;
  outDir?: string;
  emitLlmsTxt?: boolean;
  emitBrandFacts?: boolean;
  emitComponents?: boolean;
  timestamp?: string;
}

export interface AgentLensBuildOptions {
  /** Project root directory (default: process.cwd()) */
  cwd?: string;
  /** Explicit path to facts.config.json (default: <cwd>/facts.config.json) */
  configPath?: string;
  /** Output directory for static assets (default: <cwd>/public) */
  publicDir?: string;
  /** Optional build output directory (e.g., dist/) to copy generated files into */
  outDir?: string;
  /** Fail the build when any negative constraint is past its reviewBy date (default: true) */
  failOnExpiredConstraints?: boolean;
  /** Fail the build when facts.config.json does not exist (default: false) */
  failOnMissingConfig?: boolean;
  /** Emit public/llms.txt during build (default: true) */
  emitLlmsTxt?: boolean;
  /** Emit public/.well-known/brand-facts.json during build (default: true) */
  emitBrandFacts?: boolean;
  /** Emit synced React/Astro/Shopify/WP framework components (default: false in plugins) */
  emitComponents?: boolean;
  /** Reject bare-pronoun openings ("It", "They", "We", "This") in facts/summaries (default: true) */
  strictPronounChecks?: boolean;
  /** Optional reference date for constraint expiry validation */
  referenceDate?: Date;
  /** Suppress informational logs */
  silent?: boolean;
}

export interface PronounViolation {
  source: string;
  sentence: string;
  pronoun: string;
}

export interface AgentLensBuildResult {
  status: 'compiled' | 'skipped';
  configPath: string;
  config?: FactsConfig;
  llmsTxtPath?: string;
  brandFactsPath?: string;
  generatedFiles: string[];
  gitTimestamp?: string;
  ncsSummary?: NcsAuditSummary;
  pronounViolations: PronounViolation[];
  warnings: string[];
}

export type AgentLensBuildErrorCode =
  | 'CONFIG_MISSING'
  | 'SCHEMA_INVALID'
  | 'EXPIRED_CONSTRAINTS'
  | 'PRONOUN_VIOLATION'
  | 'BUILD_AUDIT_FAILED';

export class AgentLensBuildError extends Error {
  public readonly code: AgentLensBuildErrorCode;
  public readonly details: string[];

  constructor(code: AgentLensBuildErrorCode, message: string, details: string[] = []) {
    super(message);
    this.name = 'AgentLensBuildError';
    this.code = code;
    this.details = details;
  }
}

export function getDeterministicGitTimestamp(cwd: string = process.cwd()): string {
  try {
    const stdout = execSync('git log -1 --format=%cI', {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (stdout && !isNaN(Date.parse(stdout))) {
      return stdout;
    }
  } catch {
    // Git not initialized or no commits yet
  }
  return new Date().toISOString();
}

/**
 * Checks all offering summaries and negative constraint statements for multi-sentence
 * bare-pronoun fragmentation ("It", "They", "We", "This", etc.).
 */
export function checkConfigPronouns(config: FactsConfig): PronounViolation[] {
  const violations: PronounViolation[] = [];

  for (const offering of config.offerings) {
    for (const hit of findBarePronounSentences(offering.quotableSummary)) {
      violations.push({
        source: `offerings.${offering.id}.quotableSummary`,
        sentence: hit.sentence,
        pronoun: hit.pronoun,
      });
    }
  }

  for (const constraint of config.ncs.constraints) {
    // Allow leading polarity prefix like "No. Brand..." without flagging the prefix itself
    const normalized = constraint.statement.replace(/^(no|never|none)\.\s+/i, '');
    for (const hit of findBarePronounSentences(normalized)) {
      violations.push({
        source: `ncs.constraints.${constraint.id}.statement`,
        sentence: hit.sentence,
        pronoun: hit.pronoun,
      });
    }
  }

  return violations;
}

/**
 * Compiles validated FactsConfig into public/.well-known/brand-facts.json,
 * public/llms.txt, optional outDir copies, and optional framework components.
 */
export function compileFactsArtifacts(
  config: FactsConfig,
  options: CompileArtifactsOptions = {}
): CompileResult {
  const baseDir = options.baseDir ?? process.cwd();
  const publicDir = options.publicDir
    ? path.resolve(baseDir, options.publicDir)
    : path.join(baseDir, 'public');
  const emitLlmsTxt = options.emitLlmsTxt ?? true;
  const emitBrandFacts = options.emitBrandFacts ?? true;
  const emitComponents = options.emitComponents ?? false;
  const timestamp = options.timestamp ?? getDeterministicGitTimestamp(baseDir);

  const generatedFiles: string[] = [];
  const wellKnownDir = path.join(publicDir, '.well-known');
  const brandFactsPath = path.join(wellKnownDir, 'brand-facts.json');
  const llmsTxtPath = path.join(publicDir, 'llms.txt');

  const brandFactsPayload = JSON.stringify(
    {
      ...config,
      compiledAt: timestamp,
    },
    null,
    2
  );
  const llmsContent = generateLlmsTxt(config, timestamp);

  if (emitBrandFacts) {
    fs.mkdirSync(wellKnownDir, { recursive: true });
    fs.writeFileSync(brandFactsPath, brandFactsPayload, 'utf8');
    generatedFiles.push(brandFactsPath);
  }

  if (emitLlmsTxt) {
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(llmsTxtPath, llmsContent, 'utf8');
    generatedFiles.push(llmsTxtPath);
  }

  // Also mirror into build outDir when explicitly requested (e.g. Vite publicDir: false)
  if (options.outDir) {
    const resolvedOut = path.resolve(baseDir, options.outDir);
    if (emitBrandFacts) {
      const outWellKnown = path.join(resolvedOut, '.well-known');
      fs.mkdirSync(outWellKnown, { recursive: true });
      const outBrandFacts = path.join(outWellKnown, 'brand-facts.json');
      fs.writeFileSync(outBrandFacts, brandFactsPayload, 'utf8');
      generatedFiles.push(outBrandFacts);
    }
    if (emitLlmsTxt) {
      fs.mkdirSync(resolvedOut, { recursive: true });
      const outLlms = path.join(resolvedOut, 'llms.txt');
      fs.writeFileSync(outLlms, llmsContent, 'utf8');
      generatedFiles.push(outLlms);
    }
  }

  if (emitComponents) {
    const jsonLd = generateJsonLdGraph(config, timestamp);
    const components = generateFrameworkComponents(config, jsonLd, timestamp);
    for (const [relPath, content] of Object.entries(components)) {
      const fullPath = path.join(baseDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
      generatedFiles.push(fullPath);
    }
  }

  return {
    brandFactsPath,
    llmsTxtPath,
    generatedFiles,
    gitTimestamp: timestamp,
  };
}

/**
 * Shared build-time pipeline invoked by @agentlens/next and @agentlens/vite:
 *   1. Reads facts.config.json
 *   2. Validates against FactsConfigSchema (@agentlens/schema)
 *   3. Checks NCS reviewBy expiry dates
 *   4. Checks bare-pronoun openings when strictPronounChecks is enabled
 *   5. Compiles public/llms.txt and public/.well-known/brand-facts.json
 */
export function validateAndCompileBuild(
  options: AgentLensBuildOptions = {}
): AgentLensBuildResult {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const configPath = path.resolve(cwd, options.configPath ?? 'facts.config.json');
  const publicDir = options.publicDir ? path.resolve(cwd, options.publicDir) : path.join(cwd, 'public');
  const failOnExpiredConstraints = options.failOnExpiredConstraints ?? true;
  const failOnMissingConfig = options.failOnMissingConfig ?? false;
  const strictPronounChecks = options.strictPronounChecks ?? true;
  const emitLlmsTxt = options.emitLlmsTxt ?? true;
  const emitBrandFacts = options.emitBrandFacts ?? true;
  const emitComponents = options.emitComponents ?? false;
  const warnings: string[] = [];

  if (!fs.existsSync(configPath)) {
    const missingMsg = `[AgentLens] facts.config.json not found at ${configPath}. Run "npx agentlens init" to generate verified brand facts.`;
    if (failOnMissingConfig) {
      throw new AgentLensBuildError('CONFIG_MISSING', missingMsg, [configPath]);
    }
    warnings.push(missingMsg);
    return {
      status: 'skipped',
      configPath,
      generatedFiles: [],
      pronounViolations: [],
      warnings,
    };
  }

  let rawConfig: unknown;
  try {
    rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    throw new AgentLensBuildError(
      'SCHEMA_INVALID',
      `[AgentLens] Failed to parse ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      [configPath]
    );
  }

  const parsed = FactsConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    const details = parsed.error.issues.map(
      (issue) => `[${issue.path.join('.') || 'root'}]: ${issue.message}`
    );
    throw new AgentLensBuildError(
      'SCHEMA_INVALID',
      `[AgentLens] Schema validation failed for ${path.basename(configPath)}:\n  - ${details.join('\n  - ')}`,
      details
    );
  }

  const config = parsed.data;
  const ncsSummary = auditNcsConstraints(config.ncs, options.referenceDate);

  if (ncsSummary.hasExpiredConstraints) {
    const details = ncsSummary.expiredConstraints.map(
      (id) => `Constraint "${id}" has passed its reviewBy date.`
    );
    const expiryMsg = `[AgentLens] Expired Negative Constraint Schema (ncs:v1) boundaries detected: ${ncsSummary.expiredConstraints.join(', ')}. Update reviewBy dates in ${path.basename(configPath)}.`;

    if (failOnExpiredConstraints) {
      throw new AgentLensBuildError('EXPIRED_CONSTRAINTS', expiryMsg, details);
    }
    warnings.push(expiryMsg);
  }

  const pronounViolations = checkConfigPronouns(config);
  if (pronounViolations.length > 0) {
    const details = pronounViolations.map(
      (v) => `${v.source} begins sentence with bare pronoun "${v.pronoun}": "${v.sentence}"`
    );
    const pronounMsg = `[AgentLens] Strict pronoun check failed (RAG chunk ambiguity):\n  - ${details.join('\n  - ')}`;

    if (strictPronounChecks) {
      throw new AgentLensBuildError('PRONOUN_VIOLATION', pronounMsg, details);
    }
    warnings.push(pronounMsg);
  }

  const compileResult = compileFactsArtifacts(config, {
    baseDir: cwd,
    publicDir,
    outDir: options.outDir,
    emitLlmsTxt,
    emitBrandFacts,
    emitComponents,
  });

  return {
    status: 'compiled',
    configPath,
    config,
    llmsTxtPath: emitLlmsTxt ? compileResult.llmsTxtPath : undefined,
    brandFactsPath: emitBrandFacts ? compileResult.brandFactsPath : undefined,
    generatedFiles: compileResult.generatedFiles,
    gitTimestamp: compileResult.gitTimestamp,
    ncsSummary,
    pronounViolations,
    warnings,
  };
}

/**
 * Deterministic post-build audit helper for generated HTML artifacts.
 */
export function auditHtmlArtifact(
  html: string,
  targetUrl: string,
  options?: {
    config?: FactsConfig;
    robotsTxt?: string | null;
    referenceDate?: Date;
    strictPronounChecks?: boolean;
    threshold?: number;
  }
): {
  report: AgentLensReport;
  pronounViolations: PronounViolation[];
  passed: boolean;
} {
  const report = auditAndScore({
    targetUrl,
    rawHtml: html,
    hydratedHtml: html,
    robotsTxt: options?.robotsTxt,
    ncsConfig: options?.config?.ncs,
    referenceDate: options?.referenceDate,
  });

  const pronounViolations: PronounViolation[] = [];
  if (options?.strictPronounChecks !== false) {
    const bareHits = findBarePronounSentences(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    for (const hit of bareHits) {
      pronounViolations.push({
        source: targetUrl,
        sentence: hit.sentence,
        pronoun: hit.pronoun,
      });
    }
    const barePronounDeduction = report.deductions.find(
      (d) => d.ruleId === 'BARE_PRONOUN_FRAGMENTATION'
    );
    if (barePronounDeduction && pronounViolations.length === 0) {
      pronounViolations.push({
        source: targetUrl,
        sentence: barePronounDeduction.evidence,
        pronoun: 'bare-pronoun',
      });
    }
  }

  const threshold = options?.threshold ?? 80;
  const passed =
    report.sFetch >= threshold &&
    report.hardGatesTriggered.length === 0 &&
    pronounViolations.length === 0;

  return { report, pronounViolations, passed };
}
