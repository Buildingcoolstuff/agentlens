import { auditAndScore, diffDualDOM } from '@agentlens/core';
import type { GhostElement } from '@agentlens/schema';

export type McpRefactorFramework = 'nextjs' | 'vite' | 'astro' | 'html';

export interface McpPromptArgumentDefinition {
  name: string;
  description: string;
  required: boolean;
}

export type McpPromptDefinition = {
  [x: string]: unknown;
  name: string;
  description: string;
  arguments: McpPromptArgumentDefinition[];
};

export type McpPromptResult = {
  [x: string]: unknown;
  description: string;
  messages: Array<{
    role: 'user';
    content: {
      type: 'text';
      text: string;
    };
  }>;
};

export interface SsrRefactorStep {
  priority: 'critical' | 'high' | 'medium';
  category: string;
  target: string;
  problem: string;
  action: string;
}

export interface SsrRefactorPlan {
  targetUrl: string;
  framework: McpRefactorFramework;
  scores: {
    sFetch: number;
    sRender: number;
    blindnessGap: number;
    status: string;
  };
  hydrationMetrics: {
    rawWordCount: number;
    hydratedWordCount: number;
    blockRecall: number;
    numericTokenRecall: number;
    jaccardSimilarity: number;
    suspenseTrapsCount: number;
    isEmptyCsrShell: boolean;
  };
  ghostElementsCount: number;
  steps: SsrRefactorStep[];
  codeSnippet: string;
}

const VALID_FRAMEWORKS = new Set<McpRefactorFramework>(['nextjs', 'vite', 'astro', 'html']);

const FRAMEWORK_SNIPPETS: Record<McpRefactorFramework, string> = {
  nextjs: [
    '// Next.js App Router: Hoist Ghost Elements out of Client/Suspense boundaries',
    'import { AgentFactsScript } from "@agentlens/next";',
    'import config from "./facts.config.json";',
    '',
    'export default async function ProductPage() {',
    '  const data = await getCanonicalFacts(); // fetched on server, non-streaming for facts',
    '  return (',
    '    <main>',
    '      <AgentFactsScript config={config} />',
    '      <h1>{data.title}</h1>',
    '      <dl>',
    '        <dt>Price</dt>',
    '        <dd>{data.price}</dd>',
    '      </dl>',
    '    </main>',
    '  );',
    '}',
  ].join('\n'),
  vite: [
    '// Vite SSR / Static Entry: Compile facts.config.json and inject JSON-LD at build time',
    'import { defineConfig } from "vite";',
    'import { agentLensVitePlugin } from "@agentlens/vite";',
    '',
    'export default defineConfig({',
    '  plugins: [agentLensVitePlugin({ configPath: "./facts.config.json" })],',
    '});',
  ].join('\n'),
  astro: [
    '---',
    '// Astro Frontmatter runs 100% server-side at request/build time',
    'import { generateJsonLdGraph } from "@agentlens/core";',
    'import config from "../facts.config.json";',
    'const jsonLd = generateJsonLdGraph(config);',
    '---',
    '<script type="application/ld+json" set:html={JSON.stringify(jsonLd)} />',
    '<main>',
    '  <h1>{config.entity.name}</h1>',
    '</main>',
  ].join('\n'),
  html: [
    '<!-- Semantic HTML5 + Embedded JSON-LD fallback for zero-JS AI crawlers -->',
    '<script type="application/ld+json">',
    '  { "@context": "https://schema.org", "@type": "Organization", "name": "Brand Name" }',
    '</script>',
    '<main>',
    '  <h1>Canonical Heading Visible Without JavaScript</h1>',
    '  <dl><dt>Starting Price</dt><dd>$49/month</dd></dl>',
    '</main>',
  ].join('\n'),
};

export const MCP_PROMPTS: McpPromptDefinition[] = [
  {
    name: 'audit_page_geo',
    description:
      'Guided AI Search & GEO remediation workflow that audits crawler visibility, Dual-DOM Blindness Gap, and Negative Constraints.',
    arguments: [
      {
        name: 'url',
        description: 'Target page URL (e.g. https://example.com/pricing) to audit for GEO readiness.',
        required: true,
      },
      {
        name: 'framework',
        description: 'Optional target stack (nextjs, vite, astro, html) for tailored remediation code.',
        required: false,
      },
    ],
  },
  {
    name: 'fix_ssr_ghost_elements',
    description:
      'Targeted SSR refactoring prompt to eliminate Ghost Elements (client-rendered prices, specs, headings) and Next.js Suspense traps.',
    arguments: [
      {
        name: 'componentPath',
        description: 'Workspace path to the route or UI component exhibiting CSR Ghost Elements.',
        required: true,
      },
      {
        name: 'framework',
        description: 'Optional target framework (nextjs, vite, astro, html). Defaults to nextjs.',
        required: false,
      },
    ],
  },
];

export function normalizeFramework(rawFramework?: string): McpRefactorFramework {
  const normalized = (rawFramework ?? 'nextjs').trim().toLowerCase() as McpRefactorFramework;
  return VALID_FRAMEWORKS.has(normalized) ? normalized : 'nextjs';
}

function buildGhostRefactorStep(ghost: GhostElement): SsrRefactorStep {
  if (ghost.category === 'suspense-trap') {
    return {
      priority: 'critical',
      category: ghost.category,
      target: ghost.selector,
      problem: ghost.reason,
      action:
        'Await this data inside the Server Component or parent loader instead of wrapping core brand/product facts in <Suspense>. Non-rendering AI fetchers see the loading shell instead of streamed hidden templates.',
    };
  }
  return {
    priority: ghost.severity === 'critical' ? 'critical' : 'high',
    category: ghost.category,
    target: ghost.selector,
    problem: `Client-only content "${ghost.text.slice(0, 80)}" is absent from raw SSR HTML (${ghost.reason}).`,
    action: `Hoist "${ghost.text.slice(0, 60)}" out of useEffect / client-only state into SSR/SSG initial HTML and mirror it in facts.config.json.`,
  };
}

/**
 * Generates a deterministic SSR hoisting & schema remediation plan from Dual-DOM HTML inputs.
 */
export function generateSsrRefactorPlan(input: {
  rawHtml: string;
  hydratedHtml: string;
  url?: string;
  framework?: string;
}): SsrRefactorPlan {
  const framework = normalizeFramework(input.framework);
  const targetUrl = input.url?.trim() || 'https://localhost/';
  const diff = diffDualDOM(input.rawHtml, input.hydratedHtml);
  const report = auditAndScore({
    targetUrl,
    rawHtml: input.rawHtml,
    hydratedHtml: input.hydratedHtml,
  });

  const steps: SsrRefactorStep[] = [];

  if (diff.isEmptyCsrShell) {
    steps.push({
      priority: 'critical',
      category: 'csr-shell',
      target: diff.mainContainerSelector || '#root',
      problem: 'Initial HTML is an empty CSR shell; non-JS AI crawlers (GPTBot, ClaudeBot, PerplexityBot) extract near-zero facts.',
      action: 'Enable SSR/SSG prerendering for primary landing, pricing, and documentation routes before client hydration.',
    });
  }

  for (const ghost of diff.ghostElements.slice(0, 12)) {
    steps.push(buildGhostRefactorStep(ghost));
  }

  for (const deduction of report.deductions) {
    if (deduction.pillar === 'jsonld' || deduction.pillar === 'quotability') {
      steps.push({
        priority: deduction.severity === 'critical' ? 'critical' : 'medium',
        category: deduction.ruleId,
        target: deduction.pillar,
        problem: `${deduction.title}: ${deduction.evidence}`,
        action: deduction.exactFix,
      });
    }
  }

  return {
    targetUrl: report.targetUrl,
    framework,
    scores: {
      sFetch: report.sFetch,
      sRender: report.sRender,
      blindnessGap: report.blindnessGap,
      status: report.status,
    },
    hydrationMetrics: {
      rawWordCount: diff.rawWordCount,
      hydratedWordCount: diff.hydratedWordCount,
      blockRecall: Number(diff.blockRecall.toFixed(3)),
      numericTokenRecall: Number(diff.numericTokenRecall.toFixed(3)),
      jaccardSimilarity: Number(diff.jaccardSimilarity.toFixed(3)),
      suspenseTrapsCount: diff.suspenseTrapsCount,
      isEmptyCsrShell: diff.isEmptyCsrShell,
    },
    ghostElementsCount: diff.ghostElements.length,
    steps,
    codeSnippet: FRAMEWORK_SNIPPETS[framework],
  };
}

/**
 * Resolves an MCP prompt template by name and validates required arguments.
 */
export function getPromptDefinitionResult(
  name: string,
  args: Record<string, string> = {}
): McpPromptResult {
  const prompt = MCP_PROMPTS.find((item) => item.name === name);
  if (!prompt) {
    throw new Error(`Unknown prompt: ${name}`);
  }

  for (const argSpec of prompt.arguments) {
    if (argSpec.required && (!args[argSpec.name] || !args[argSpec.name]?.trim())) {
      throw new Error(`Missing required prompt argument "${argSpec.name}" for prompt "${name}".`);
    }
  }

  const framework = normalizeFramework(args['framework']);

  if (name === 'audit_page_geo') {
    const url = args['url']!.trim();
    return {
      description: prompt.description,
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Audit "${url}" for Generative Engine Optimization (GEO) and AI Crawler Readiness (${framework} stack):`,
              '',
              `1. Call \`audit_url_or_html\` with { url: "${url}" } to measure S_fetch, S_render, Blindness Gap (ΔS), robots.txt AI-crawler access, JSON-LD, and NCS expiration.`,
              '2. If local `facts.config.json` is present, call `compile_brand_facts` to verify well-known endpoints and entity freshness.',
              '3. If Ghost Elements or ΔS > 15 appear, capture the rendered DOM and call `generate_ssr_refactor_plan` with rawHtml + hydratedHtml + framework="' + framework + '".',
              '4. Before editing copy, run `verify_claim_against_ncs` on key product claims so copy never contradicts declared negative constraints.',
              '5. Summarize exact numeric deductions first, then propose minimal SSR/JSON-LD diffs.',
            ].join('\n'),
          },
        },
      ],
    };
  }

  const componentPath = args['componentPath']!.trim();
  return {
    description: prompt.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: [
            `Eliminate SSR Ghost Elements and Streaming Suspense traps in \`${componentPath}\` (${framework}):`,
            '',
            '1. Read the component and identify any pricing tables, numeric specs, H1/H2 headings, or JSON-LD rendered only inside client hooks (`useEffect`, client-fetched queries, or nested `<Suspense>`).',
            '2. Call `extract_ghost_csr_elements` or `generate_ssr_refactor_plan` with sample raw SSR HTML vs hydrated HTML to confirm exact missing blocks.',
            `3. Refactor \`${componentPath}\` to render canonical prices, specs, and headings synchronously on the server (${framework}), using semantic HTML (<dl>/<dt>/<dd>, <table>, <h1>).`,
            '4. Preserve existing UI interactivity for secondary widgets while guaranteeing 100% numeric & heading recall without JavaScript.',
          ].join('\n'),
        },
      },
    ],
  };
}
