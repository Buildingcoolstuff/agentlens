import { describe, it, expect } from 'vitest';
import {
  parseRobotsTxt,
  checkBotPath,
  auditRobotsForPath,
  diffDualDOM,
  analyzeQuotability,
  auditJsonLd,
  verifyClaimAgainstNcs,
  auditAndScore,
  generateSvgBadge,
  generateUnavailableBadge,
  buildShieldsEndpointJson,
  isSafePublicHostname,
  validatePublicHttpUrl,
} from '../src/index.js';
import type { NegativeConstraintSchemaV1Type } from '@agentlens/schema';

describe('RFC 9309 robots.txt Parser', () => {
  const robotsTxt = `
User-agent: Googlebot
Disallow: /private/
Allow: /private/public-preview/

User-agent: OAI-SearchBot
Disallow: /admin/
Allow: /

User-agent: GPTBot
Disallow: /

User-agent: *
Disallow: /secret/
Allow: /secret/open$
`;

  const parsed = parseRobotsTxt(robotsTxt);

  it('correctly parses user-agent groups and rules', () => {
    expect(parsed.groups.length).toBeGreaterThanOrEqual(4);
  });

  it('applies longest pattern match and allows tie-breaker per RFC 9309', () => {
    // Googlebot should be allowed on /private/public-preview/ because Allow rule is longer than Disallow: /private/
    const check1 = checkBotPath(parsed, 'Googlebot', '/private/public-preview/item-1');
    expect(check1.allowed).toBe(true);

    const check2 = checkBotPath(parsed, 'Googlebot', '/private/other');
    expect(check2.allowed).toBe(false);
  });

  it('differentiates SearchBot from Training Crawler', () => {
    const audit = auditRobotsForPath(robotsTxt, '/');
    const searchBot = audit.botResults.find((b) => b.botName === 'OAI-SearchBot');
    const trainingBot = audit.botResults.find((b) => b.botName === 'GPTBot');

    expect(searchBot?.allowed).toBe(true);
    expect(searchBot?.category).toBe('search');

    expect(trainingBot?.allowed).toBe(false);
    expect(trainingBot?.category).toBe('training');
    expect(trainingBot?.penalizeOnBlock).toBe(false); // Training bot block does not penalize GEO search score
  });

  it('handles end-of-string pattern matching with $', () => {
    const checkOpen = checkBotPath(parsed, 'otherbot', '/secret/open');
    expect(checkOpen.allowed).toBe(true);

    const checkOpenSub = checkBotPath(parsed, 'otherbot', '/secret/open/extra');
    expect(checkOpenSub.allowed).toBe(false);
  });
});

describe('Dual-DOM Differ & Next.js Streaming Suspense', () => {
  const rawHtml = `
  <!DOCTYPE html>
  <html>
    <body>
      <main>
        <h1>Garuda Velocity X9</h1>
        <p>The premier carbon-plated marathon shoe for elite runners.</p>
        <div hidden id="S:1">
          <span class="price">$249.00</span>
          <span class="specs">Weight: 198g</span>
        </div>
        <template id="B:2">
          <div>Loading sizes...</div>
        </template>
      </main>
    </body>
  </html>
  `;

  const hydratedHtml = `
  <!DOCTYPE html>
  <html>
    <body>
      <main>
        <h1>Garuda Velocity X9</h1>
        <p>The premier carbon-plated marathon shoe for elite runners.</p>
        <div class="pricing-card">
          <span id="product-price" class="price">$249.00</span>
          <span class="specs">Weight: 198g</span>
          <span class="stock">In Stock</span>
        </div>
      </main>
    </body>
  </html>
  `;

  it('detects Next.js streaming suspense traps', () => {
    const diff = diffDualDOM(rawHtml, hydratedHtml);
    expect(diff.hasSuspenseTraps).toBe(true);
    expect(diff.suspenseTrapsCount).toBe(2);
    expect(diff.ghostElements.some((g) => g.category === 'suspense-trap')).toBe(true);
  });

  it('extracts ghost elements present in hydrated DOM but missing from raw SSR', () => {
    const diff = diffDualDOM(rawHtml, hydratedHtml);
    expect(diff.ghostElements.length).toBeGreaterThan(0);
    expect(diff.mainContainerSelector).toBe('main');
  });

  it('detects empty CSR shell', () => {
    const emptyRaw = '<html><body><div id="root"></div></body></html>';
    const bigHydrated = `<html><body><main>${'Content word '.repeat(350)}</main></body></html>`;
    const diff = diffDualDOM(emptyRaw, bigHydrated);
    expect(diff.isEmptyCsrShell).toBe(true);
  });
});

describe('Quotability & Fact-to-Noise Analysis', () => {
  it('detects high marketing puffery noise vs concrete facts', () => {
    const pufferyHtml = `
      <h1>SuperProduct</h1>
      <p>This is a revolutionary, world-class, seamless, game-changing platform with cutting-edge synergy.</p>
    `;
    const analysis = analyzeQuotability(pufferyHtml);
    expect(analysis.noiseUnitsCount).toBeGreaterThan(3);
    expect(analysis.factToNoiseRatio).toBeLessThan(0.5);
  });

  it('recognizes top-30% direct answer and subject-first statements', () => {
    const goodHtml = `
      <h1>Garuda Velocity X9</h1>
      <p>The Garuda Velocity X9 is a carbon-plated marathon road racing shoe engineered for sub-3-hour distance runners, weighing 198g with a 40mm heel stack and priced at $249.</p>
    `;
    const analysis = analyzeQuotability(goodHtml);
    expect(analysis.h1EntityNamedInUpperThird).toBe(true);
    expect(analysis.hasUpperThirdDirectAnswer).toBe(true);
    expect(analysis.top30PercentScore).toBeGreaterThanOrEqual(70);
  });
});

describe('JSON-LD Integrity & Visible Parity', () => {
  it('detects visible parity between JSON-LD and raw HTML', () => {
    const htmlWithParity = `
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Garuda Velocity X9",
            "price": "249",
            "priceCurrency": "USD",
            "sameAs": ["https://www.wikidata.org/entity/Q12345678"]
          }
          </script>
        </head>
        <body>
          <h1>Garuda Velocity X9</h1>
          <p>Price: $249 USD</p>
        </body>
      </html>
    `;

    const audit = auditJsonLd(htmlWithParity);
    expect(audit.hasJsonLd).toBe(true);
    expect(audit.hasWikidataAuthority).toBe(true);
    expect(audit.visibleParityScore).toBe(100);
  });

  it('flags missing visible parity when JSON-LD claims unlisted prices', () => {
    const htmlWithoutParity = `
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Phantom Shoe",
            "price": "999"
          }
          </script>
        </head>
        <body>
          <h1>Unrelated Page</h1>
        </body>
      </html>
    `;

    const audit = auditJsonLd(htmlWithoutParity);
    expect(audit.parityIssues.length).toBeGreaterThan(0);
    expect(audit.visibleParityScore).toBeLessThan(50);
  });
});

describe('Negative Constraint Schema (NCS) Guard', () => {
  const ncs: NegativeConstraintSchemaV1Type = {
    schemaVersion: 'ncs:v1',
    constraints: [
      {
        id: 'nc-waterproof',
        capability: 'waterproof',
        value: false,
        modality: 'cannot',
        statement: 'No. The Garuda Velocity X9 is not waterproof and is engineered strictly for dry road running.',
        asOf: '2026-01-01',
        reviewBy: '2027-01-01',
        evidence: 'https://garuda.shoes/specs/velocity-x9',
        aliases: ['water resistance', 'submersible', 'gore-tex', 'wet weather'],
      },
    ],
    closedWorld: [
      {
        class: 'Supported Running Surfaces',
        exhaustive: true,
        members: ['Paved Road', 'All-Weather Track'],
        asOf: '2026-01-01',
      },
    ],
  };

  it('contradicts claims asserting forbidden negative capabilities', () => {
    const result = verifyClaimAgainstNcs('Is the shoe waterproof for rainy weather?', ncs);
    expect(result.status).toBe('contradicted');
    expect(result.matchedConstraint?.id).toBe('nc-waterproof');
  });

  it('supports claims correctly stating the negative constraint', () => {
    const result = verifyClaimAgainstNcs('This shoe is not waterproof and should not be used in water.', ncs);
    expect(result.status).toBe('supported');
  });

  it('enforces closed-world boundaries', () => {
    const result = verifyClaimAgainstNcs('Supported running surfaces include mountain trail', ncs);
    expect(result.status).toBe('contradicted');
  });
});

describe('Full 7-Pillar Deterministic Scorer', () => {
  it('runs complete audit and produces scores and deductions', () => {
    const rawHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Garuda Velocity X9",
            "price": "249",
            "sameAs": ["https://www.wikidata.org/entity/Q10000000"]
          }
          </script>
        </head>
        <body>
          <main data-agent-section="main">
            <h1>Garuda Velocity X9</h1>
            <p>The Garuda Velocity X9 is a premier road racing shoe engineered for distance running, weighing 198g at $249.</p>
          </main>
        </body>
      </html>
    `;

    const report = auditAndScore({
      targetUrl: 'https://garuda.shoes/velocity-x9',
      rawHtml,
      hydratedHtml: rawHtml,
      robotsTxt: 'User-agent: *\nAllow: /',
    });

    expect(report.sFetch).toBeGreaterThan(60);
    expect(report.sRender).toBeGreaterThan(60);
    expect(report.pillars.robots?.score).toBe(100);
    expect(report.pillars.renderParity?.score).toBe(100);
    expect(report.deductions.length).toBeGreaterThanOrEqual(0);
  });

  it('preserves query parameters in robots.txt matching per RFC 9309', () => {
    const robotsTxt = `
User-agent: *
Disallow: /*?variant=
Allow: /
`;
    // URL with query parameter should trigger Disallow
    const reportBlocked = auditAndScore({
      targetUrl: 'https://garuda.shoes/products?variant=123',
      rawHtml: '<main><h1>Products</h1></main>',
      robotsTxt,
    });
    expect(reportBlocked.pillars.robots?.deductions.length).toBeGreaterThan(0);

    // URL without query parameter should be Allowed
    const reportAllowed = auditAndScore({
      targetUrl: 'https://garuda.shoes/products',
      rawHtml: '<main><h1>Products</h1></main>',
      robotsTxt,
    });
    expect(reportAllowed.pillars.robots?.deductions.length).toBe(0);
  });
});

describe('CSS Selector Escaping (differ.ts)', () => {
  it('generates valid CSS selectors for Tailwind classes and numeric IDs', async () => {
    const { buildCssSelector } = await import('../src/index.js');

    expect(buildCssSelector({ tag: 'span', className: 'w-1/2' })).toBe('span[class~="w-1/2"]');
    expect(buildCssSelector({ tag: 'div', className: 'text-[14px]' })).toBe('div[class~="text-[14px]"]');
    expect(buildCssSelector({ tag: 'button', className: 'p-2.5' })).toBe('button[class~="p-2.5"]');
    expect(buildCssSelector({ tag: 'div', id: '123-product' })).toBe('[id="123-product"]');
    expect(buildCssSelector({ tag: 'section', id: 'pricing' })).toBe('#pricing');
    expect(buildCssSelector({ tag: 'p', className: 'description' })).toBe('p.description');
  });
});

describe('International Currency Recognition (Issue #15)', () => {
  it('recognizes global currencies in quotability fact analyzer', () => {
    const html = `
      <main>
        <h1>Global E-Commerce</h1>
        <p>The Australian edition is priced at 120 AUD and ships tomorrow.</p>
        <p>The Tokyo edition is priced at 15000 JPY.</p>
        <p>The Seoul model costs ₩150000.</p>
        <p>The Stockholm model costs 450 kr.</p>
        <p>The Zurich edition costs 180 CHF.</p>
        <p>The Sao Paulo model is R$ 350.</p>
      </main>
    `;

    const result = analyzeQuotability(html);
    expect(result.factUnitsCount).toBeGreaterThanOrEqual(6);
    expect(result.detectedFacts.length).toBeGreaterThanOrEqual(6);
  });
});

describe('JSON-LD Price Parity Normalization (Issue #18)', () => {
  it('matches formatted prices with commas, decimals, and European formatting', async () => {
    const { isPricePresentInText } = await import('../src/index.js');

    // JSON-LD has numeric 1250, visible text has "$1,250"
    expect(isPricePresentInText(1250, 'USD', 'Buy now for $1,250.')).toBe(true);

    // JSON-LD has "1250", visible text has "$1,250.00"
    expect(isPricePresentInText('1250', 'USD', 'Special offer: $1,250.00 today')).toBe(true);

    // JSON-LD has 1250, visible text has European dot "1.250 €"
    expect(isPricePresentInText(1250, 'EUR', 'Preis: 1.250 € inkl. MwSt')).toBe(true);

    // JSON-LD has 249.00, visible text has "$249"
    expect(isPricePresentInText(249.00, 'USD', 'Priced at $249 only')).toBe(true);

    // JSON-LD has 1250, visible text has Scandinavian space "1 250 kr"
    expect(isPricePresentInText(1250, 'SEK', 'Endast 1 250 kr i butik')).toBe(true);

    // Unrelated price should fail
    expect(isPricePresentInText(9999, 'USD', 'Buy now for $1,250.')).toBe(false);
  });
});

describe('Marketing Puffery Lexicon Expansion (Issue #26)', () => {
  it('detects corporate buzzwords and flags them as noise', () => {
    const buzzwordHtml = `
      <main>
        <h1>Next-Gen Cloud Platform</h1>
        <p>Our turnkey, frictionless solution offers hyper-growth and mission-critical capabilities.</p>
        <p>Experience future-proof, all-in-one architecture designed for industry-leading performance.</p>
        <p>We deliver bespoke, transformative, bulletproof, and phenomenal results.</p>
      </main>
    `;

    const result = analyzeQuotability(buzzwordHtml);
    expect(result.noiseUnitsCount).toBeGreaterThanOrEqual(10);
    expect(result.detectedPuffery).toContain('turnkey');
    expect(result.detectedPuffery).toContain('frictionless');
    expect(result.detectedPuffery).toContain('hypergrowth');
    expect(result.detectedPuffery).toContain('missioncritical');
    expect(result.detectedPuffery).toContain('futureproof');
  });
});

describe('Robots.txt Crawl-Delay Advisory (Issue #31)', () => {
  it('parses crawl-delay directive and generates advisory for high delays', () => {
    const robotsTxtWithHighDelay = `
User-agent: *
Crawl-delay: 10
Allow: /
`;
    const auditHigh = auditRobotsForPath(robotsTxtWithHighDelay, '/');
    expect(auditHigh.crawlDelay).toBe(10);
    expect(auditHigh.advisories?.length).toBeGreaterThan(0);
    expect(auditHigh.advisories?.[0]).toContain('High crawl-delay detected (10 seconds)');

    const robotsTxtWithLowDelay = `
User-agent: *
Crawl-delay: 2
Allow: /
`;
    const auditLow = auditRobotsForPath(robotsTxtWithLowDelay, '/');
    expect(auditLow.crawlDelay).toBe(2);
    expect(auditLow.advisories?.length).toBe(0);
  });
});

describe('Dynamic SVG Badge Generator & Shields.io Endpoint (Issue #37)', () => {
  it('renders green, amber, and red SVG badges across score thresholds and styles', () => {
    const greenFlat = generateSvgBadge(94);
    expect(greenFlat).toContain('#10b981');
    expect(greenFlat).toContain('Agent Readiness');
    expect(greenFlat).toContain('94/100');
    expect(greenFlat).toContain('<linearGradient');

    const amberSquare = generateSvgBadge(68, {
      label: 'GEO Readiness',
      style: 'flat-square',
    });
    expect(amberSquare).toContain('#f59e0b');
    expect(amberSquare).toContain('GEO Readiness');
    expect(amberSquare).toContain('68/100');
    expect(amberSquare).toContain('rx="0"');
    expect(amberSquare).not.toContain('<linearGradient');

    const redUpperEscaped = generateSvgBadge(42, {
      label: 'A<B>&"C"',
      style: 'for-the-badge',
    });
    expect(redUpperEscaped).toContain('#ef4444');
    expect(redUpperEscaped).toContain('height="28"');
    expect(redUpperEscaped).toContain('42/100');
    expect(redUpperEscaped).toContain('A&lt;B&gt;&amp;&quot;C&quot;');
  });

  it('generates slate fallback badges and Shields.io endpoint JSON payloads', () => {
    const unavailable = generateUnavailableBadge('GEO Readiness', 'unavailable');
    expect(unavailable).toContain('#64748b');
    expect(unavailable).toContain('unavailable');

    expect(buildShieldsEndpointJson(94)).toEqual({
      schemaVersion: 1,
      label: 'GEO Readiness',
      message: '94/100',
      color: 'brightgreen',
    });
    expect(buildShieldsEndpointJson(70, 'AI Score')).toEqual({
      schemaVersion: 1,
      label: 'AI Score',
      message: '70/100',
      color: 'yellow',
    });
    expect(buildShieldsEndpointJson(45)).toEqual({
      schemaVersion: 1,
      label: 'GEO Readiness',
      message: '45/100',
      color: 'red',
    });
  });
});

describe('Red-Team Security & Edge-Case Hardening (@agentlens/core)', () => {
  it('blocks trailing-dot localhost, CGNAT, obfuscated numeric/IPv4-mapped IPv6, creds, and non-standard ports', () => {
    expect(isSafePublicHostname('localhost.')).toBe(false);
    expect(isSafePublicHostname('100.64.0.1')).toBe(false);
    expect(isSafePublicHostname('0x7f000001')).toBe(false);
    expect(isSafePublicHostname('2130706433')).toBe(false);
    expect(isSafePublicHostname('::ffff:127.0.0.1')).toBe(false);
    expect(isSafePublicHostname('64:ff9b::7f00:1')).toBe(false);
    expect(isSafePublicHostname('example.com')).toBe(true);

    expect(() => validatePublicHttpUrl('https://user:pass@example.com/')).toThrow(/credentials/i);
    expect(() => validatePublicHttpUrl('https://example.com:8443/')).toThrow(/Port/);
    expect(validatePublicHttpUrl('https://example.com/docs').toString()).toBe('https://example.com/docs');
  });

  it('handles NaN scores, invalid hex colors, UTF-8 BOM + duplicate robots groups, and linear wildcard matching', () => {
    const nanSvg = generateSvgBadge(Number.NaN);
    expect(nanSvg).toContain('#64748b');
    expect(nanSvg).toContain('unavailable');
    expect(buildShieldsEndpointJson(Number.NaN).color).toBe('lightgrey');

    const safeColorSvg = generateSvgBadge(92, { color: 'red" onload="alert(1)' });
    expect(safeColorSvg).not.toContain('onload=');

    const bomMergedRobots =
      '\uFEFFUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /private/\n';
    const parsed = parseRobotsTxt(bomMergedRobots);
    expect(checkBotPath(parsed, 'OAI-SearchBot', '/private/secret').allowed).toBe(false);

    const evilPatternRobots = 'User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*a*a*b$\n';
    const evilParsed = parseRobotsTxt(evilPatternRobots);
    const nonMatchingLong = '/' + 'a'.repeat(500) + 'c';
    expect(checkBotPath(evilParsed, 'OAI-SearchBot', nonMatchingLong).allowed).toBe(true);
  });

  it('preserves $0 offers in JSON-LD, avoids prototype pollution, enforces negated NCS checks, and gates empty HTML', () => {
    const htmlWithZeroPriceAndProto = `<!doctype html><html><head>
      <script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[
        {"@type":"constructor","name":"Starter"},
        {"@type":"Product","name":"Starter","offers":[{"@type":"Offer","price":0,"priceCurrency":"USD"}]}
      ]}
      </script>
    </head><body><h1>Starter</h1><p>Starter Free tier costs $0 USD forever.</p></body></html>`;

    const jsonld = auditJsonLd(htmlWithZeroPriceAndProto);
    expect(jsonld.hasJsonLd).toBe(true);
    expect(jsonld.nodes.find((n) => n.type === 'Product')?.price).toBe(0);
    expect(jsonld.nodes.some((n) => n.type === 'constructor')).toBe(true);
    expect(jsonld.duplicateTypes).toEqual([]);
    expect(jsonld.visibleParityScore).toBe(100);

    const ncs: NegativeConstraintSchemaV1Type = {
      schemaVersion: 'ncs:v1',
      constraints: [
        {
          id: 'nc-1',
          capability: 'offline-mode',
          value: false,
          modality: 'cannot',
          statement: 'No. AgentLens cannot work offline without network connectivity.',
          asOf: '2026-10-01',
          reviewBy: '2027-12-31',
          evidence: 'https://agentlens.dev/docs/offline',
          aliases: ['work offline'],
        },
        {
          id: 'nc-2',
          capability: 'cloud-gpu',
          value: false,
          modality: 'does-not',
          statement: 'No. AgentLens does not require external GPU clusters.',
          asOf: '2026-10-01',
          reviewBy: '2027-12-31',
          evidence: 'https://agentlens.dev/docs/compute',
          aliases: ['gpu cluster'],
        },
      ],
      closedWorld: [],
    };

    const negatedClaim = verifyClaimAgainstNcs('Our app cannot work offline in airplane mode.', ncs);
    expect(negatedClaim.status).toBe('supported');

    const contradictingSecond = verifyClaimAgainstNcs(
      'Our app cannot work offline, and requires a gpu cluster.',
      ncs
    );
    expect(contradictingSecond.status).toBe('contradicted');
    expect(contradictingSecond.matchedConstraint?.id).toBe('nc-2');

    const emptyReport = auditAndScore({
      targetUrl: 'https://example.com',
      rawHtml: '<html><body></body></html>',
      hydratedHtml: '<html><body></body></html>',
    });
    expect(emptyReport.hardGatesTriggered).toContain('NO_VISIBLE_CONTENT');
  });
});
