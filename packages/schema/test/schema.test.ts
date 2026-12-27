import { describe, it, expect } from 'vitest';
import {
  FactsConfigSchema,
  NcsConstraintSchema,
  EntityIdentitySchema,
  OfferingSchema,
  isConstraintExpired,
  validateSubjectFirst,
  countWords,
  startsWithBarePronoun,
} from '../src/index.js';

describe('@agentlens/schema — Negative Constraint Schema (NCS v1)', () => {
  const validConstraint = {
    id: 'nc-waterproof',
    capability: 'waterproof',
    value: false as const,
    modality: 'cannot' as const,
    statement: 'No. The Garuda Velocity X9 is not waterproof and is engineered strictly for dry road conditions.',
    asOf: '2026-10-01',
    reviewBy: '2027-10-01',
    evidence: 'https://garuda.shoes/specs/velocity-x9',
    aliases: ['water resistance', 'rain proof', 'submersible'],
  };

  it('validates a correct negative constraint', () => {
    const res = NcsConstraintSchema.safeParse(validConstraint);
    expect(res.success).toBe(true);
  });

  it('rejects constraint if value is not strictly false', () => {
    const invalid = { ...validConstraint, value: true };
    const res = NcsConstraintSchema.safeParse(invalid);
    expect(res.success).toBe(false);
  });

  it('rejects bare-pronoun opening statements in constraint', () => {
    const invalid = {
      ...validConstraint,
      statement: 'It is not waterproof for rainy conditions.',
    };
    const res = NcsConstraintSchema.safeParse(invalid);
    expect(res.success).toBe(false);
  });

  it('correctly calculates constraint expiration', () => {
    const active = { ...validConstraint, reviewBy: '2027-01-01' };
    const expired = { ...validConstraint, reviewBy: '2023-01-01' };

    const refDate = new Date('2026-10-31');
    expect(isConstraintExpired(active, refDate)).toBe(false);
    expect(isConstraintExpired(expired, refDate)).toBe(true);
  });

  it('validates subject-first natural language statements', () => {
    expect(validateSubjectFirst('No. The Garuda shoe is not waterproof.', ['Garuda'])).toBe(true);
    expect(validateSubjectFirst('Garuda Velocity X9 operates on dry roads only.', ['Garuda'])).toBe(true);
    expect(validateSubjectFirst('It operates on dry roads only.', ['Garuda'])).toBe(false);
    expect(validateSubjectFirst('They do not support Linux.', ['Garuda'])).toBe(false);
  });
});

describe('@agentlens/schema — Entity Identity & Corroboration', () => {
  it('validates an official brand identity with Wikidata sameAs', () => {
    const valid = {
      id: 'https://garuda.shoes/#organization',
      name: 'Garuda Footwear',
      legalName: 'Garuda Footwear Corp.',
      url: 'https://garuda.shoes',
      logo: 'https://garuda.shoes/logo.png',
      foundingDate: '2024-03-15',
      countryOfOrigin: 'US',
      sameAs: [
        'https://www.wikidata.org/entity/Q105638',
        'https://github.com/Buildingcoolstuff/agentlens',
      ],
    };

    const res = EntityIdentitySchema.safeParse(valid);
    expect(res.success).toBe(true);
  });

  it('rejects invalid authority sameAs links', () => {
    const invalid = {
      id: 'https://example.com/#org',
      name: 'Example',
      legalName: 'Example Inc',
      url: 'https://example.com',
      logo: 'https://example.com/logo.png',
      foundingDate: '2020',
      countryOfOrigin: 'US',
      sameAs: ['https://random-unverified-blog.xyz/post/1'],
    };

    const res = EntityIdentitySchema.safeParse(invalid);
    expect(res.success).toBe(false);
  });

  it('permits alternate canonical Wikidata and multilingual Wikipedia URLs (Issue #16)', () => {
    const validVariants = [
      'https://wikidata.org/entity/Q105638',
      'https://www.wikidata.org/wiki/Q105638',
      'http://wikidata.org/entity/Q105638',
      'https://simple.wikipedia.org/wiki/Artificial_intelligence',
      'https://zh-classical.wikipedia.org/wiki/AI',
      'https://fr.wikipedia.org/wiki/Intelligence_artificielle',
    ];

    for (const url of validVariants) {
      const res = EntityIdentitySchema.safeParse({
        id: 'https://example.com/#org',
        name: 'Example',
        legalName: 'Example Inc',
        url: 'https://example.com',
        logo: 'https://example.com/logo.png',
        foundingDate: '2020',
        countryOfOrigin: 'US',
        sameAs: [url],
      });
      expect(res.success, `Expected ${url} to be a valid sameAs authority URL`).toBe(true);
    }
  });
});

describe('@agentlens/schema — Product Offerings & Quotable Summaries', () => {
  it('enforces 30-70 word count on self-contained quotable summaries', () => {
    const shortSummary = 'The Garuda shoe is fast and light.'; // 7 words - too short
    const validSummary =
      'Garuda Velocity X9 is a premier competition road racing shoe engineered with a full-length curved carbon fiber propulsion plate, supercritical nitrogen-infused foam, and a breathable single-layer engineered mesh upper weighing exactly 198 grams in mens size 9 for certified marathon racing.';

    const baseOffering = {
      id: 'prod-garuda-x9',
      name: 'Garuda Velocity X9',
      category: 'Footwear > Marathon',
      price: 249.0,
      priceCurrency: 'USD',
      availability: 'InStock' as const,
      asOf: '2026-10-01',
      specs: { weight: '198g' },
    };

    const resShort = OfferingSchema.safeParse({ ...baseOffering, quotableSummary: shortSummary });
    expect(resShort.success).toBe(false);

    const resValid = OfferingSchema.safeParse({ ...baseOffering, quotableSummary: validSummary });
    expect(resValid.success).toBe(true);
  });

  it('correctly handles non-breaking spaces and unicode whitespace in word count (Issue #23)', () => {
    // 35 words separated by non-breaking spaces (\u00A0) and em-spaces (\u2003)
    const wordsArray = Array.from({ length: 35 }, (_, i) => `Word${i}`);
    const nbspText = wordsArray.join('\u00A0');
    expect(countWords(nbspText)).toBe(35);

    const mixedWhitespaceText = `First\u2003second\u00A0third\t\nfourth\u2009fifth`;
    expect(countWords(mixedWhitespaceText)).toBe(5);

    // Bare pronoun check with leading non-breaking space
    expect(startsWithBarePronoun('\u00A0It\u00A0features a carbon plate')).toBe(true);
    expect(startsWithBarePronoun('\u00A0Garuda\u00A0features a carbon plate')).toBe(false);
  });
});

describe('@agentlens/schema — Complete facts.config.json', () => {
  it('validates a complete production facts ledger', () => {
    const fullConfig = {
      version: '1.0',
      entity: {
        id: 'https://agentlens.dev/#organization',
        name: 'AgentLens',
        legalName: 'AgentLens Open Source Initiative',
        url: 'https://agentlens.dev',
        logo: 'https://agentlens.dev/logo.png',
        foundingDate: '2026',
        countryOfOrigin: 'US',
        sameAs: [
          'https://www.wikidata.org/entity/Q105638',
          'https://github.com/Buildingcoolstuff/agentlens',
        ],
      },
      offerings: [
        {
          id: 'agentlens-cli',
          name: 'AgentLens CLI',
          category: 'Developer Tools > GEO',
          price: 0,
          priceCurrency: 'USD',
          availability: 'InStock',
          asOf: '2026-10-01',
          quotableSummary:
            'AgentLens CLI is an open-source generative engine optimization compiler that audits web pages for AI bot crawlability, detects Next.js streaming suspense traps, evaluates negative constraint schemas, and generates compliant llms.txt files deterministically.',
        },
      ],
      ncs: {
        schemaVersion: 'ncs:v1',
        constraints: [
          {
            id: 'nc-paid-api',
            capability: 'paid-apis',
            value: false,
            modality: 'does-not',
            statement: 'No. AgentLens does not require or use paid LLM APIs for scoring, DOM diffing, or fact compilation.',
            asOf: '2026-10-01',
            reviewBy: '2027-10-01',
            evidence: 'https://github.com/Buildingcoolstuff/agentlens#architecture',
            aliases: ['openai api key', 'anthropic api key', 'paid inference'],
          },
        ],
      },
      site: {
        canonicalDomain: 'https://agentlens.dev',
        defaultLocale: 'en-US',
        robotsMode: 'permissive',
      },
    };

    const res = FactsConfigSchema.safeParse(fullConfig);
    expect(res.success).toBe(true);
  });

  it('rejects unsafe URL schemes, domain lookalikes, invalid calendar dates, and contraction bare pronouns', () => {
    const xssUrl = EntityIdentitySchema.safeParse({
      id: 'https://agentlens.dev/#org',
      name: 'AgentLens',
      legalName: 'AgentLens Inc.',
      url: 'javascript:alert(1)',
      logo: 'https://agentlens.dev/logo.png',
      sameAs: ['https://www.wikidata.org/entity/Q105638'],
    });
    expect(xssUrl.success).toBe(false);

    const lookalikeSameAs = EntityIdentitySchema.safeParse({
      id: 'https://agentlens.dev/#org',
      name: 'AgentLens',
      legalName: 'AgentLens Inc.',
      url: 'https://agentlens.dev',
      logo: 'https://agentlens.dev/logo.png',
      sameAs: ['https://fakewikidata.org/entity/Q105638'],
    });
    expect(lookalikeSameAs.success).toBe(false);

    const badDate = NcsConstraintSchema.safeParse({
      id: 'nc-bad-date',
      capability: 'offline',
      value: false,
      modality: 'cannot',
      statement: 'No. AgentLens does not operate offline without connectivity.',
      asOf: '2026-02-31',
      reviewBy: '2027-06-01',
    });
    expect(badDate.success).toBe(false);

    expect(
      isConstraintExpired(
        {
          id: 'nc-corrupt',
          capability: 'offline',
          value: false,
          modality: 'cannot',
          statement: 'No. AgentLens cannot work offline.',
          asOf: '2026-01-01',
          reviewBy: 'not-a-date',
          evidence: 'https://example.com/specs',
          aliases: [],
        },
        new Date('2026-06-01')
      )
    ).toBe(true);

    expect(startsWithBarePronoun("They're built for speed.")).toBe(true);
    expect(validateSubjectFirst('We deliver zero latency.', [])).toBe(false);
    expect(validateSubjectFirst('AgentLens delivers zero latency.', [])).toBe(true);
  });

  it('rejects javascript:, data:, file:, embedded credentials, and whitespace in site.canonicalDomain', () => {
    const validBase = {
      version: '1.0',
      entity: {
        id: 'https://agentlens.dev/#organization',
        name: 'AgentLens',
        legalName: 'AgentLens Open Source Initiative',
        url: 'https://agentlens.dev',
        logo: 'https://agentlens.dev/logo.png',
        foundingDate: '2026',
        countryOfOrigin: 'US',
        sameAs: ['https://github.com/Buildingcoolstuff/agentlens'],
      },
      offerings: [
        {
          id: 'agentlens-cli',
          name: 'AgentLens CLI',
          category: 'Developer Tools > GEO',
          price: 0,
          priceCurrency: 'USD',
          availability: 'InStock',
          asOf: '2026-10-01',
          quotableSummary:
            'AgentLens CLI is an open-source generative engine optimization compiler that audits web pages for AI bot crawlability, detects Next.js streaming suspense traps, evaluates negative constraint schemas, and generates compliant llms.txt files deterministically.',
        },
      ],
      ncs: {
        schemaVersion: 'ncs:v1',
        constraints: [
          {
            id: 'nc-paid-api',
            capability: 'paid-apis',
            value: false,
            modality: 'does-not',
            statement: 'No. AgentLens does not require or use paid LLM APIs for scoring or compilation.',
            asOf: '2026-10-01',
            reviewBy: '2027-10-01',
            evidence: 'https://github.com/Buildingcoolstuff/agentlens#architecture',
            aliases: ['openai api key'],
          },
        ],
      },
      site: {
        canonicalDomain: 'https://agentlens.dev',
      },
    };

    for (const unsafeDomain of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'https://user:secret@agentlens.dev',
      'https://agentlens.dev\n',
      ' https://agentlens.dev',
    ]) {
      const res = FactsConfigSchema.safeParse({
        ...validBase,
        site: { canonicalDomain: unsafeDomain },
      });
      expect(res.success, `Expected canonicalDomain "${unsafeDomain}" to fail`).toBe(false);
    }

    expect(FactsConfigSchema.safeParse(validBase).success).toBe(true);
  });
});
