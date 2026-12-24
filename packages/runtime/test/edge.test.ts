import { describe, it, expect } from 'vitest';
import type { FactsConfig } from '@agentlens/schema';
import {
  buildLlmsFullTxt,
  createAgentLensEdgeMiddleware,
  createBadgeWorkerHandler,
  createBrandFactsRouteHandler,
  createCloudflareWorkerHandler,
  createLlmsRouteHandler,
  createLlmsStreamResponse,
  detectAiBotRequest,
} from '../src/edge.js';

const SAMPLE_CONFIG: FactsConfig = {
  version: '1.0',
  entity: {
    id: 'https://garuda.shoes/#organization',
    name: 'Garuda Athletics',
    legalName: 'Garuda Athletics Inc.',
    url: 'https://garuda.shoes',
    logo: 'https://garuda.shoes/logo.png',
    foundingDate: '2024-01-01',
    countryOfOrigin: 'US',
    sameAs: ['https://www.wikidata.org/entity/Q11000000'],
  },
  offerings: [
    {
      id: 'velocity-x9',
      name: 'Garuda Velocity X9',
      category: 'Footwear > Running',
      price: 249,
      priceCurrency: 'USD',
      availability: 'InStock',
      asOf: '2026-01-01',
      quotableSummary:
        'Garuda Velocity X9 is a carbon-plated marathon road racing shoe engineered for paved track competition, featuring a 40mm heel stack, weighing 198g, and priced at 249 USD with 8mm heel drop.',
      specs: {
        weight: '198g',
        heelStack: '40mm',
      },
    },
  ],
  ncs: {
    schemaVersion: 'ncs:v1',
    constraints: [
      {
        id: 'nc-waterproof',
        capability: 'waterproof',
        value: false,
        modality: 'cannot',
        statement: 'No. Garuda Velocity X9 is not waterproof and must only be worn on dry roads.',
        asOf: '2026-01-01',
        reviewBy: '2028-12-31',
        evidence: 'https://garuda.shoes/specs',
        aliases: ['waterproof', 'wet weather'],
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
  },
  site: {
    canonicalDomain: 'https://garuda.shoes',
    defaultLocale: 'en-US',
    robotsMode: 'permissive',
  },
};

describe('@agentlens/runtime/edge — Dynamic /llms.txt & Edge Content Negotiation (Issue #39)', () => {
  it('detects AI Search indexers, User fetchers, Training bots, and Accept headers accurately', () => {
    const oai = detectAiBotRequest(
      new Request('https://garuda.shoes/', {
        headers: { 'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 (compatible; OAI-SearchBot/1.0)' },
      })
    );
    expect(oai.isAiBot).toBe(true);
    expect(oai.botName).toBe('OAI-SearchBot');
    expect(oai.category).toBe('search');

    const claude = detectAiBotRequest('Claude-SearchBot/1.0');
    expect(claude.isAiBot).toBe(true);
    expect(claude.botName).toBe('Claude-SearchBot');

    const perplexity = detectAiBotRequest('PerplexityBot/1.0');
    expect(perplexity.isAiBot).toBe(true);
    expect(perplexity.botName).toBe('PerplexityBot');

    const trainingDefault = detectAiBotRequest('GPTBot/1.2');
    expect(trainingDefault.isAiBot).toBe(false);
    expect(trainingDefault.category).toBe('training');

    const trainingEnabled = detectAiBotRequest('GPTBot/1.2', { includeTrainingBots: true });
    expect(trainingEnabled.isAiBot).toBe(true);

    const acceptMd = detectAiBotRequest(
      new Request('https://garuda.shoes/docs', {
        headers: {
          'User-Agent': 'Mozilla/5.0 Chrome/131.0',
          Accept: 'text/markdown, text/html;q=0.9',
        },
      })
    );
    expect(acceptMd.isAiBot).toBe(false);
    expect(acceptMd.prefersMarkdown).toBe(true);
  });

  it('streams /llms.txt and expanded /llms-full.txt via Next.js Route Handler', async () => {
    const getLlms = createLlmsRouteHandler({
      config: SAMPLE_CONFIG,
      timestamp: '2026-12-09T00:00:00.000Z',
    });
    const res = await getLlms(new Request('https://garuda.shoes/llms.txt'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/markdown');
    expect(res.headers.get('Vary')).toContain('User-Agent');

    const body = await res.text();
    expect(body).toContain('# Garuda Athletics');
    expect(body).toContain('## Boundaries & Negative Constraints (ncs:v1)');
    expect(body).toContain('WATERPROOF');

    const fullText = buildLlmsFullTxt(SAMPLE_CONFIG, {
      timestamp: '2026-12-09T00:00:00.000Z',
      extraSections: '## Dynamic Inventory\n- In stock: 14 units',
    });
    expect(fullText).toContain('## Canonical JSON-LD Graph');
    expect(fullText).toContain('## Dynamic Inventory');

    const getFull = createLlmsRouteHandler({
      config: SAMPLE_CONFIG,
      full: true,
      chunkSize: 256,
    });
    const fullRes = await getFull(new Request('https://garuda.shoes/llms-full.txt'));
    expect(await fullRes.text()).toContain('Canonical JSON-LD Graph');
  });

  it('serves /.well-known/brand-facts.json via Brand Facts Route Handler', async () => {
    const getBrandFacts = createBrandFactsRouteHandler({
      config: SAMPLE_CONFIG,
      timestamp: '2026-12-09T00:00:00.000Z',
    });
    const res = await getBrandFacts(new Request('https://garuda.shoes/.well-known/brand-facts.json'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const json = (await res.json()) as { entity: { name: string }; compiledAt: string };
    expect(json.entity.name).toBe('Garuda Athletics');
    expect(json.compiledAt).toBe('2026-12-09T00:00:00.000Z');
  });

  it('negotiates clean Markdown for AI crawlers and passes human browser requests through', async () => {
    const middleware = createAgentLensEdgeMiddleware({
      config: SAMPLE_CONFIG,
      timestamp: '2026-12-09T00:00:00.000Z',
      resolvePageMarkdown: ({ pathname, bot }) => {
        if (pathname === '/products/velocity-x9') {
          return `# Garuda Velocity X9\nServed cleanly to ${bot.botName || 'Markdown client'}`;
        }
        return undefined;
      },
    });

    // 1. Human Chrome browser requesting product HTML -> returns null (passes to origin)
    const humanRes = await middleware(
      new Request('https://garuda.shoes/products/velocity-x9', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/132.0',
          Accept: 'text/html,application/xhtml+xml',
        },
      })
    );
    expect(humanRes).toBeNull();

    // 2. OAI-SearchBot requesting product route -> receives dynamic Markdown negotiation
    const botRes = await middleware(
      new Request('https://garuda.shoes/products/velocity-x9', {
        headers: {
          'User-Agent': 'OAI-SearchBot/1.0',
        },
      })
    );
    expect(botRes).not.toBeNull();
    expect(botRes?.headers.get('X-AgentLens-Negotiated')).toBe('1');
    expect(botRes?.headers.get('X-AgentLens-Bot')).toBe('OAI-SearchBot');
    expect(await botRes?.text()).toContain('Served cleanly to OAI-SearchBot');

    // 3. Direct Cloudflare Worker adapter falls back to originFetch for humans
    const worker = createCloudflareWorkerHandler(
      { config: SAMPLE_CONFIG },
      async () => new Response('<html>Origin HTML</html>', { status: 200 })
    );
    const cfHuman = await worker.fetch(
      new Request('https://garuda.shoes/', {
        headers: { 'User-Agent': 'Mozilla/5.0 Safari/605.1.15', Accept: 'text/html' },
      })
    );
    expect(await cfHuman.text()).toBe('<html>Origin HTML</html>');

    const cfBot = await worker.fetch(
      new Request('https://garuda.shoes/', {
        headers: { 'User-Agent': 'PerplexityBot/1.0' },
      })
    );
    expect(cfBot.headers.get('X-AgentLens-Bot')).toBe('PerplexityBot');
    expect(await cfBot.text()).toContain('## Boundaries & Negative Constraints (ncs:v1)');
  });

  it('streams multi-chunk UTF-8 text reliably', async () => {
    const payload = 'Garuda Boundary Line\n'.repeat(100);
    const res = createLlmsStreamResponse(payload, { chunkSize: 128 });
    expect(await res.text()).toBe(payload);
  });
});

describe('createBadgeWorkerHandler (Issue #37)', () => {
  it('returns 400 unavailable SVG when missing url/domain parameter', async () => {
    const worker = createBadgeWorkerHandler();
    const res = await worker.fetch(new Request('https://badge.agentlens.dev/score'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Content-Type')).toContain('image/svg+xml');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('#64748b');
    expect(body).toContain('missing url');
  });

  it('audits upstream HTML and serves 24h cached SVG badge and Shields.io JSON', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (target.endsWith('/robots.txt')) {
        return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      }
      return new Response(
        `<!doctype html><html><head><title>Garuda Store</title>
        <meta name="description" content="Direct storefront data with clear pricing." />
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Garuda Pro"}</script>
        </head><body><main><h1>Garuda Pro</h1><p>Direct price: $199 USD in stock.</p></main></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }) as typeof fetch;

    try {
      const worker = createBadgeWorkerHandler();

      const svgRes = await worker.fetch(
        new Request('https://badge.agentlens.dev/score?url=https://garuda.example.com&style=flat-square')
      );
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get('Content-Type')).toContain('image/svg+xml');
      expect(svgRes.headers.get('Cache-Control')).toBe('public, max-age=86400, s-maxage=86400');
      const svgText = await svgRes.text();
      expect(svgText).toContain('<svg');
      expect(svgText).toContain('GEO Readiness');
      expect(svgText).toContain('/100');

      const jsonRes = await worker.fetch(
        new Request('https://badge.agentlens.dev/score?url=https://garuda.example.com&format=shields&label=AI%20GEO')
      );
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get('Content-Type')).toContain('application/json');
      const jsonBody = (await jsonRes.json()) as {
        schemaVersion: number;
        label: string;
        message: string;
        color: string;
      };
      expect(jsonBody.schemaVersion).toBe(1);
      expect(jsonBody.label).toBe('AI GEO');
      expect(jsonBody.message).toMatch(/^\d+\/100$/);
      expect(['brightgreen', 'yellow', 'red']).toContain(jsonBody.color);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns neutral fallback SVG when upstream site fails', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('Bad Gateway', { status: 502 })) as typeof fetch;

    try {
      const worker = createBadgeWorkerHandler();
      const res = await worker.fetch(
        new Request('https://badge.agentlens.dev/score?domain=down.example.com')
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('image/svg+xml');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = await res.text();
      expect(body).toContain('#64748b');
      expect(body).toContain('unavailable');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enforces HEAD semantics, q=0 weight, extraSections on string llmsTxt, CSP & SSRF guards', async () => {
    const middleware = createAgentLensEdgeMiddleware({
      llmsTxt: '# Static Base',
      extraSections: '## Custom Footer\n- Verified line',
      config: SAMPLE_CONFIG,
    });

    // HEAD returns metadata headers with empty body
    const headRes = await middleware(new Request('https://garuda.shoes/llms.txt', { method: 'HEAD' }));
    expect(headRes).not.toBeNull();
    expect(headRes?.status).toBe(200);
    expect(headRes?.headers.get('X-AgentLens-Negotiated')).toBe('1');
    expect(await headRes?.text()).toBe('');

    const llmsRes = await middleware(new Request('https://garuda.shoes/llms.txt'));
    const llmsBody = await llmsRes?.text();
    expect(llmsBody).toContain('# Static Base');
    expect(llmsBody).toContain('## Custom Footer');

    // Accept: text/markdown;q=0 must NOT negotiate Markdown
    const qZeroRes = await middleware(
      new Request('https://garuda.shoes/docs', {
        headers: {
          'User-Agent': 'Mozilla/5.0 Chrome/132.0',
          Accept: 'text/html, text/markdown;q=0',
        },
      })
    );
    expect(qZeroRes).toBeNull();

    // Badge worker blocks CGNAT / trailing-dot SSRF and returns JSON error on ?format=shields
    const worker = createBadgeWorkerHandler();
    const blockedSvg = await worker.fetch(
      new Request('https://badge.agentlens.dev/score?url=http://100.64.0.1/admin')
    );
    expect(blockedSvg.status).toBe(400);
    expect(blockedSvg.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(await blockedSvg.text()).toContain('blocked');

    const blockedShields = await worker.fetch(
      new Request('https://badge.agentlens.dev/score?url=http://localhost./&format=shields')
    );
    expect(blockedShields.status).toBe(400);
    expect(blockedShields.headers.get('Content-Type')).toContain('application/json');
    expect((await blockedShields.json()) as { message: string }).toMatchObject({
      schemaVersion: 1,
      message: 'blocked',
      color: 'lightgrey',
    });
  });
});

describe('@agentlens/runtime/edge — Custom Paths, Negotiation Controls & Badge Edge Cases', () => {
  const customPathsConfig = {
    version: '1.0' as const,
    entity: {
      id: 'https://edge-custom.example/#org',
      name: 'EdgeCustom',
      legalName: 'EdgeCustom Systems Inc.',
      url: 'https://edge-custom.example',
      logo: 'https://edge-custom.example/logo.png',
      foundingDate: '2025',
      countryOfOrigin: 'US',
      sameAs: ['https://www.wikidata.org/entity/Q105638'],
    },
    offerings: [
      {
        id: 'edge-sdk',
        name: 'Edge SDK',
        category: 'Developer Tools',
        price: 0,
        priceCurrency: 'USD',
        availability: 'InStock' as const,
        asOf: '2026-10-01',
        quotableSummary:
          'Edge SDK executes zero-dependency request negotiation cleanly inside edge workers.',
        specs: { runtime: 'Web Standards' },
      },
    ],
    ncs: {
      schemaVersion: 'ncs:v1' as const,
      constraints: [
        {
          id: 'nc-node',
          capability: 'nodejs-builtins',
          value: false as const,
          modality: 'does-not' as const,
          statement: 'No. Edge SDK does not require Node.js built-in modules.',
          asOf: '2026-10-01',
          reviewBy: '2027-12-31',
          evidence: 'https://edge-custom.example/docs',
          aliases: ['node fs', 'node crypto'],
        },
      ],
      closedWorld: [],
    },
    site: {
      canonicalDomain: 'https://edge-custom.example',
      defaultLocale: 'en-US',
      robotsMode: 'permissive' as const,
    },
  };

  it('supports custom path overrides and leaves unconfigured routes untouched', async () => {
    const middleware = createAgentLensEdgeMiddleware({
      config: customPathsConfig,
      timestamp: '2026-10-01T00:00:00.000Z',
      paths: {
        llmsTxt: '/ai/llms.txt',
        llmsFullTxt: '/ai/llms-full.txt',
        brandFacts: '/ai/brand-facts.json',
      },
    });

    const customLlms = await middleware(new Request('https://edge-custom.example/ai/llms.txt'));
    expect(customLlms?.status).toBe(200);
    expect(await customLlms?.text()).toContain('# EdgeCustom');

    const customFull = await middleware(new Request('https://edge-custom.example/ai/llms-full.txt'));
    expect(customFull?.status).toBe(200);
    expect(await customFull?.text()).toContain('Canonical JSON-LD Graph');

    const customFacts = await middleware(new Request('https://edge-custom.example/ai/brand-facts.json'));
    expect(customFacts?.status).toBe(200);
    expect(customFacts?.headers.get('Content-Type')).toContain('application/json');

    // Overridden default paths pass through when user browser requests them
    const defaultLlms = await middleware(
      new Request('https://edge-custom.example/llms.txt', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
    );
    expect(defaultLlms).toBeNull();
  });

  it('passes through non-GET/HEAD methods and honors negotiation toggles and null page resolvers', async () => {
    const middleware = createAgentLensEdgeMiddleware({
      config: customPathsConfig,
      negotiateOnAiBot: false,
      negotiateOnAcceptMarkdown: false,
      resolvePageMarkdown: (ctx) =>
        ctx.pathname === '/skip-me' ? null : `# Custom markdown for ${ctx.pathname}\n`,
    });

    const postReq = await middleware(
      new Request('https://edge-custom.example/llms.txt', { method: 'POST' })
    );
    expect(postReq).toBeNull();

    const headLlms = await middleware(
      new Request('https://edge-custom.example/llms.txt', { method: 'HEAD' })
    );
    expect(headLlms?.status).toBe(200);
    expect(await headLlms?.text()).toBe('');

    const botPage = await middleware(
      new Request('https://edge-custom.example/docs', {
        headers: { 'User-Agent': 'OAI-SearchBot/1.0' },
      })
    );
    expect(botPage).toBeNull();

    const mdPage = await middleware(
      new Request('https://edge-custom.example/docs', {
        headers: { Accept: 'text/markdown, text/html;q=0.5' },
      })
    );
    expect(mdPage).toBeNull();

    const negotiatingMiddleware = createAgentLensEdgeMiddleware({
      config: customPathsConfig,
      resolvePageMarkdown: (ctx) =>
        ctx.pathname === '/skip-me' ? null : `# Custom markdown for ${ctx.pathname}\n`,
    });

    const skippedPage = await negotiatingMiddleware(
      new Request('https://edge-custom.example/skip-me', {
        headers: { 'User-Agent': 'OAI-SearchBot/1.0' },
      })
    );
    expect(skippedPage).toBeNull();

    const resolvedPage = await negotiatingMiddleware(
      new Request('https://edge-custom.example/pricing', {
        headers: { 'User-Agent': 'OAI-SearchBot/1.0' },
      })
    );
    expect(resolvedPage?.status).toBe(200);
    expect(resolvedPage?.headers.get('X-AgentLens-Negotiated')).toBe('1');
    expect(await resolvedPage?.text()).toContain('# Custom markdown for /pricing');
  });

  it('rejects missing url and private/invalid badge targets in Shields JSON and SVG modes', async () => {
    const worker = createBadgeWorkerHandler();

    const missingShields = await worker.fetch(
      new Request('https://badge.agentlens.dev/score?format=shields')
    );
    expect(missingShields.status).toBe(400);
    expect(await missingShields.json()).toMatchObject({
      schemaVersion: 1,
      message: 'missing url',
      color: 'lightgrey',
    });

    const blockedIpv6 = await worker.fetch(
      new Request('https://badge.agentlens.dev/score?domain=http://[::1]/')
    );
    expect(blockedIpv6.status).toBe(400);
    expect(await blockedIpv6.text()).toContain('blocked');

    const invalidScheme = await worker.fetch(
      new Request('https://badge.agentlens.dev/score?url=ftp://example.com')
    );
    expect(invalidScheme.status).toBe(400);
    expect(await invalidScheme.text()).toContain('invalid url');
  });
});
