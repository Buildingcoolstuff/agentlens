import { describe, it, expect } from 'vitest';
import type { FactsConfig } from '@agentlens/schema';
import {
  generateFrameworkComponents,
  generateJsonLdGraph,
  generateLlmsTxt,
} from '../src/compiler.js';

const TIMESTAMP = '2026-10-01T12:00:00.000Z';

function buildCompilerFixture(): FactsConfig {
  return {
    version: '1.0',
    entity: {
      id: 'https://oreilly-demo.example/#organization',
      name: 'O\'Reilly & Co <Labs>',
      legalName: 'OReilly & Co Labs </script> Inc.',
      url: 'https://oreilly-demo.example',
      logo: 'https://oreilly-demo.example/logo.png',
      foundingDate: '2024',
      countryOfOrigin: 'US',
      sameAs: ['https://www.wikidata.org/entity/Q105638'],
    },
    offerings: [
      {
        id: 'starter-free',
        name: 'Starter & Free "Core"',
        category: 'Developer Tools',
        price: 0,
        priceCurrency: 'USD',
        availability: 'InStock',
        asOf: '2026-10-01',
        quotableSummary:
          'O\'Reilly & Co Labs builds deterministic verification tooling costing $0 USD with strict zero-retention parsing and <xml> safe normalization across desktop terminals and CI build runners.',
        specs: {
          latencyMs: 12,
          offlineCapable: false,
          escapeSample: '5" x 3\' <unit>',
        },
      },
    ],
    ncs: {
      schemaVersion: 'ncs:v1',
      constraints: [
        {
          id: 'nc-no-cloud-sync',
          capability: 'cloud-sync',
          value: false,
          modality: 'cannot',
          statement:
            'No. O\'Reilly & Co Labs cannot upload private source trees to third-party servers.',
          asOf: '2026-10-01',
          reviewBy: '2027-12-31',
          evidence: 'https://oreilly-demo.example/security',
          aliases: ['cloud upload', 'telemetry sync'],
        },
        {
          id: 'nc-no-gpu',
          capability: 'gpu-requirement',
          value: false,
          modality: 'does-not',
          statement:
            'No. Starter & Free Core does not require dedicated CUDA GPUs for validation.',
          asOf: '2026-10-01',
          reviewBy: '2027-12-31',
          evidence: 'https://oreilly-demo.example/specs',
          aliases: ['nvidia gpu'],
        },
      ],
      closedWorld: [],
    },
    site: {
      canonicalDomain: 'https://oreilly-demo.example',
      defaultLocale: 'en-US',
      robotsMode: 'permissive',
    },
  };
}

describe('@agentlens/core — Artifact & Framework Compiler', () => {
  it('compiles llms.txt with negative boundaries prioritized ahead of offerings', () => {
    const config = buildCompilerFixture();
    const llmsTxt = generateLlmsTxt(config, TIMESTAMP);

    expect(llmsTxt).toContain('# O\'Reilly & Co <Labs>');
    expect(llmsTxt).toContain('## Boundaries & Negative Constraints (ncs:v1)');
    expect(llmsTxt).toContain('CLOUD-SYNC');
    expect(llmsTxt).toContain('No. O\'Reilly & Co Labs cannot upload private source trees');
    expect(llmsTxt).toContain('0 USD');

    const boundariesIdx = llmsTxt.indexOf('## Boundaries & Negative Constraints (ncs:v1)');
    const offeringsIdx = llmsTxt.indexOf('Starter & Free');
    expect(boundariesIdx).toBeGreaterThan(-1);
    expect(offeringsIdx).toBeGreaterThan(boundariesIdx);
  });

  it('compiles canonical JSON-LD @graph preserving $0 offers and entity links', () => {
    const config = buildCompilerFixture();
    const graph = generateJsonLdGraph(config, TIMESTAMP) as {
      '@context': string;
      '@graph': Array<Record<string, unknown>>;
    };

    expect(graph['@context']).toBe('https://schema.org');
    expect(Array.isArray(graph['@graph'])).toBe(true);
    expect(graph['@graph'].length).toBeGreaterThanOrEqual(2);

    const org = graph['@graph'].find((node) => node['@type'] === 'Organization');
    expect(org).toBeDefined();
    expect(org?.sameAs).toEqual(['https://www.wikidata.org/entity/Q105638']);

    const product = graph['@graph'].find((node) => node['@type'] === 'Product');
    expect(product).toBeDefined();
    const offers = product?.offers as Record<string, unknown> | undefined;
    expect(offers?.price).toBe(0);
    expect(offers?.priceCurrency).toBe('USD');
  });

  it('emits TSX, Astro, Shopify Liquid, and WordPress PHP templates with proper escaping', () => {
    const config = buildCompilerFixture();
    const jsonLd = generateJsonLdGraph(config, TIMESTAMP);
    const outputs = generateFrameworkComponents(config, jsonLd, TIMESTAMP);

    expect(Object.keys(outputs).sort()).toEqual([
      'agentlens-facts.php',
      'components/AgentFacts.astro',
      'components/AgentFacts.tsx',
      'snippets/agentlens-facts.liquid',
    ]);

    const tsx = outputs['components/AgentFacts.tsx']!;
    expect(tsx).toContain('application/ld+json');
    expect(tsx).toContain('dangerouslySetInnerHTML');
    expect(tsx).toContain('\\\\u003c/script\\\\u003e');
    expect(tsx).toContain('Boundaries & Constraints:');

    const astro = outputs['components/AgentFacts.astro']!;
    expect(astro).toContain('application/ld+json');
    expect(astro).toContain('set:html={jsonLd}');
    expect(astro).toContain('{"O\'Reilly & Co <Labs> — Verified Specifications"}');
    expect(astro).toContain('\\\\u003c/script\\\\u003e');

    const liquid = outputs['snippets/agentlens-facts.liquid']!;
    expect(liquid).toContain('application/ld+json');
    expect(liquid).toContain('{% raw %}');
    expect(liquid).toContain('\\u003c/script\\u003e');
    expect(liquid).toContain('O&#39;Reilly &amp; Co Labs');

    const php = outputs['agentlens-facts.php']!;
    expect(php).toContain('<?php');
    expect(php).toContain('"@context": "https://schema.org"');
    expect(php).not.toContain('\\" @context\\"');
    expect(php).not.toContain('\\"@context\\"');
    expect(php).toContain("O\\'Reilly \\\\u0026 Co \\\\u003cLabs\\\\u003e");
    expect(php).toContain('O&#39;Reilly &amp; Co &lt;Labs&gt; Verified Facts');
    expect(php).toContain('\\\\u003c/script\\\\u003e');
  });

  it('prevents Shopify Liquid SSTI breakout and preserves exact JSON.parse() round-trip', () => {
    const base = buildCompilerFixture();
    const sstiPayload = '{{ 7*7 }} {% assign x = 1 %} {% endraw %}{{ 7*7 }}{% raw %}';
    const config: FactsConfig = {
      ...base,
      entity: {
        ...base.entity,
        name: `Acme ${sstiPayload}`,
      },
      offerings: [
        {
          ...base.offerings[0]!,
          quotableSummary:
            `Acme Verification Suite ${sstiPayload} inspects local SSR output deterministically across Node and Edge pipelines without paid external APIs or telemetry transmission.`,
        },
      ],
    };

    const jsonLd = generateJsonLdGraph(config, TIMESTAMP);
    const outputs = generateFrameworkComponents(config, jsonLd, TIMESTAMP);
    const liquid = outputs['snippets/agentlens-facts.liquid']!;

    // Extract JSON-LD inside <script type="application/ld+json">...</script>
    const scriptMatch = /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/.exec(liquid);
    expect(scriptMatch).not.toBeNull();
    const scriptInner = scriptMatch![1]!;
    expect(scriptInner.startsWith('{% raw %}')).toBe(true);
    expect(scriptInner.endsWith('{% endraw %}')).toBe(true);

    // Between the outer {% raw %} and {% endraw %}, NO unescaped Liquid delimiters or nested endraw exist
    const innerJsonText = scriptInner.slice('{% raw %}'.length, -'{% endraw %}'.length).trim();
    expect(innerJsonText).not.toContain('{{');
    expect(innerJsonText).not.toContain('{%');
    expect(innerJsonText).not.toContain('%}');
    expect(innerJsonText).not.toContain('{% endraw %}');

    // Rendered JSON parses cleanly and reproduces exact original SSTI string values
    const parsedJsonLd = JSON.parse(innerJsonText) as { '@graph': Array<Record<string, unknown>> };
    expect(parsedJsonLd['@graph'][0]!['name']).toBe(`Acme ${sstiPayload}`);

    // Visible HTML inside Liquid escapes {, }, % cleanly inside raw blocks
    const htmlPart = liquid.slice(liquid.indexOf('<div data-agent-section="verified-facts"'));
    expect(htmlPart).not.toContain('{{ 7*7 }}');
    expect(htmlPart).not.toContain('{% assign');
    expect(htmlPart).toContain('&#123;&#123; 7*7 &#125;&#125;');
  });

  it('prevents JSX and Astro expression injection across attributes, script tags, and timestamps', () => {
    const base = buildCompilerFixture();
    const adversarialText = '" onClick={alert(1)} </script><script>alert(1)</script> {process.env.SECRET}';
    const config: FactsConfig = {
      ...base,
      entity: {
        ...base.entity,
        name: adversarialText,
      },
      ncs: {
        ...base.ncs,
        constraints: [
          {
            ...base.ncs.constraints[0]!,
            statement: `No. Product cannot run ${adversarialText} safely on production environments.`,
          },
        ],
      },
    };
    const maliciousTimestamp = '2026-10-01{process.env.X}';
    const jsonLd = generateJsonLdGraph(config, maliciousTimestamp);
    const outputs = generateFrameworkComponents(config, jsonLd, maliciousTimestamp);

    for (const key of ['components/AgentFacts.tsx', 'components/AgentFacts.astro'] as const) {
      const code = outputs[key]!;

      // 1. Inside const jsonLd = "...", <script / </script> must remain Unicode-escaped so
      // injected script text can never terminate the outer <script type="application/ld+json">.
      const jsonLdMatch = /const jsonLd = ("(?:\\.|[^"\\])*");/.exec(code);
      expect(jsonLdMatch).not.toBeNull();
      const evaluatedJsonLd = JSON.parse(jsonLdMatch![1]!) as string;
      expect(evaluatedJsonLd.toLowerCase()).not.toContain('</script>');
      expect(evaluatedJsonLd.toLowerCase()).not.toContain('<script');
      const parsedGraph = JSON.parse(evaluatedJsonLd) as { '@graph': Array<Record<string, unknown>> };
      expect(parsedGraph['@graph'][0]!['name']).toBe(adversarialText);

      // 2. Outside valid JS double-quoted string literals, ZERO injected attributes, scripts,
      // or JSX/Astro expressions may appear.
      const codeWithoutStringLiterals = code.replace(/"(?:\\.|[^"\\])*"/g, '""');
      expect(codeWithoutStringLiterals).not.toContain('onClick');
      expect(codeWithoutStringLiterals).not.toContain('alert(1)');
      expect(codeWithoutStringLiterals).not.toContain('process.env');
      expect(codeWithoutStringLiterals).not.toContain('</script>');

      // 3. Malicious timestamp must stay inside a quoted JS string expression in JSX/Astro
      expect(code).not.toMatch(/Verified as of:\s*2026-10-01\{process\.env\.X\}/);
      expect(code).toContain('Verified as of: {"2026-10-01{process.env.X}"}');
    }
  });

  it('emits valid PHP single-quoted JSON-LD without corrupted backslash quotes and round-trips through JSON.parse()', () => {
    const config = buildCompilerFixture();
    const jsonLd = generateJsonLdGraph(config, TIMESTAMP);
    const outputs = generateFrameworkComponents(config, jsonLd, TIMESTAMP);
    const php = outputs['agentlens-facts.php']!;

    const match = /\$json_ld = '([\s\S]*?)';\n\s*echo '<script type="application\/ld\+json">'/.exec(php);
    expect(match).not.toBeNull();
    const phpSingleQuotedBody = match![1]!;

    // Simulate PHP single-quoted string evaluation (ONLY \' -> ' and \\ -> \)
    const evaluatedByPhp = phpSingleQuotedBody.replace(/\\(.)/g, (_full, ch: string) =>
      ch === '\\' || ch === "'" ? ch : `\\${ch}`
    );

    const parsed = JSON.parse(evaluatedByPhp) as { '@graph': Array<Record<string, unknown>> };
    expect(parsed['@graph'][0]!['name']).toBe("O'Reilly & Co <Labs>");
    expect(parsed['@graph'][0]!['legalName']).toBe('OReilly & Co Labs </script> Inc.');
    expect(parsed['@graph'][1]!['name']).toBe('Starter & Free "Core"');
  });
});
