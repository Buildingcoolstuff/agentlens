/**
 * SARIF v2.1.0 Exporter (sarif.ts)
 *
 * Emits GitHub Actions compliant Static Analysis Results Interchange Format (SARIF)
 * annotations for CI/CD pipelines and the GitHub Code Scanning tab.
 */

import type { AgentLensReport, Deduction } from '@agentlens/schema';
import { formatArtifactLocationUri } from './github.js';

export interface SarifLog {
  $schema: string;
  version: string;
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: Array<{
          id: string;
          name: string;
          shortDescription: { text: string };
          fullDescription: { text: string };
          helpUri: string;
          defaultConfiguration: {
            level: 'error' | 'warning' | 'note';
          };
        }>;
      };
    };
    results: Array<{
      ruleId: string;
      level: 'error' | 'warning' | 'note';
      message: { text: string };
      locations?: Array<{
        physicalLocation: {
          artifactLocation: { uri: string };
          region?: { startLine: number };
        };
      }>;
      properties?: Record<string, unknown>;
    }>;
  }>;
}

function mapSeverityToSarifLevel(sev: Deduction['severity']): 'error' | 'warning' | 'note' {
  switch (sev) {
    case 'critical':
      return 'error';
    case 'high':
      return 'error';
    case 'medium':
      return 'warning';
    case 'low':
    case 'info':
    default:
      return 'note';
  }
}

type SarifLevel = 'error' | 'warning' | 'note';

interface CollectedSarifReport {
  rules: Array<{ id: string; title: string; exactFix: string; level: SarifLevel }>;
  results: SarifLog['runs'][number]['results'];
}

function collectSarifEntries(report: AgentLensReport, cwd?: string): CollectedSarifReport {
  const artifactUri = formatArtifactLocationUri(report.targetUrl, cwd);
  const rules: CollectedSarifReport['rules'] = [];

  for (const d of report.deductions) {
    rules.push({
      id: d.ruleId,
      title: d.title,
      exactFix: d.exactFix,
      level: mapSeverityToSarifLevel(d.severity),
    });
  }

  const results: SarifLog['runs'][number]['results'] = report.deductions.map((d) => ({
    ruleId: d.ruleId,
    level: mapSeverityToSarifLevel(d.severity),
    message: {
      text: `[Pillar: ${d.pillar}] ${d.title} (Lost ${d.lostPoints} pts).\nEvidence: ${d.evidence}\nFix: ${d.exactFix}`,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: artifactUri },
          region: { startLine: 1 },
        },
      },
    ],
    properties: {
      lostPoints: d.lostPoints,
      pillar: d.pillar,
    },
  }));

  return { rules, results };
}

function buildSarifLog(entries: CollectedSarifReport[]): SarifLog {
  const rulesMap = new Map<string, { id: string; title: string; exactFix: string; level: SarifLevel }>();
  const allResults: SarifLog['runs'][number]['results'] = [];

  for (const entry of entries) {
    for (const rule of entry.rules) {
      if (!rulesMap.has(rule.id)) {
        rulesMap.set(rule.id, rule);
      }
    }
    allResults.push(...entry.results);
  }

  const sarifRules = Array.from(rulesMap.values()).map((r) => ({
    id: r.id,
    name: r.id,
    shortDescription: { text: r.title },
    fullDescription: { text: `${r.title}. Recommended Fix: ${r.exactFix}` },
    helpUri: `https://agentlens.dev/rules/${r.id.toLowerCase()}`,
    defaultConfiguration: {
      level: r.level,
    },
  }));

  return {
    $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'AgentLens',
            version: '1.0.0',
            informationUri: 'https://github.com/Buildingcoolstuff/agentlens',
            rules: sarifRules,
          },
        },
        results: allResults,
      },
    ],
  };
}

export function generateSarifReport(
  report: AgentLensReport,
  options?: { cwd?: string }
): SarifLog {
  return buildSarifLog([collectSarifEntries(report, options?.cwd)]);
}

/**
 * Generates a unified SARIF v2.1.0 report covering multiple page audits from a batch sitemap run.
 */
export function generateBatchSarifReport(
  reports: AgentLensReport[],
  options?: { cwd?: string }
): SarifLog {
  return buildSarifLog(reports.map((report) => collectSarifEntries(report, options?.cwd)));
}
