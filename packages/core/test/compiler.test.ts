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
    expect(liquid).toContain('\\u003c/script\\u003e');
    expect(liquid).toContain('O&#39;Reilly &amp; Co Labs');

    const php = outputs['agentlens-facts.php']!;
    expect(php).toContain('<?php');
    expect(php).toContain("O\\'Reilly \\\\u0026 Co \\\\u003cLabs\\\\u003e");
    expect(php).toContain('O&#39;Reilly &amp; Co &lt;Labs&gt; Verified Facts');
    expect(php).toContain('\\\\u003c/script\\\\u003e');
  });
});
