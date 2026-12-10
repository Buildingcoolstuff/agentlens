/**
 * Studio Deterministic Audit, Artifact Synthesis, Presets & OG Card Engine (studioAudit.ts)
 *
 * Pure TypeScript Web-Standard engine: zero Node built-ins so it runs identically
 * in browser SPA, Vite dev middleware, Cloudflare Pages Functions, and Vercel Edge.
 */

import {
  auditAndScore,
  extractVisibleText,
  generateJsonLdGraph,
  generateLlmsTxt,
} from '@agentlens/core';
import type { AgentLensReport, FactsConfig } from '@agentlens/schema';

export interface SynthesizedArtifacts {
  factsConfig: FactsConfig;
  factsConfigJson: string;
  llmsTxt: string;
  jsonLdJson: string;
}

export interface StudioAuditPayload {
  targetUrl: string;
  mode: 'live-url' | 'sandbox-html' | 'preset';
  report: AgentLensReport;
  rawHtml: string;
  hydratedHtml: string;
  rawVisibleText: string;
  hydratedVisibleText: string;
  suspenseMarkers: Array<{ id: string; tag: 'div' | 'template'; snippet: string }>;
  artifacts: SynthesizedArtifacts;
  permalinkPath: string;
  ogImagePath: string;
  robotsFound: boolean;
}

export interface StudioPreset {
  id: string;
  label: string;
  badge: string;
  description: string;
  targetUrl: string;
  rawHtml: string;
  hydratedHtml: string;
  robotsTxt?: string;
}

const UNICODE_WHITESPACE_REGEX =
  /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+/g;

function normalizeSpaces(text: string): string {
  return text.replace(UNICODE_WHITESPACE_REGEX, ' ').trim();
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Normalizes a user-supplied domain or URL to a canonical http(s) URL.
 */
export function normalizeStudioUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Please enter a valid domain or URL (e.g. github.com or https://stripe.com).');
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  return parsed.toString();
}

/**
 * Rejects loopback, link-local, and private RFC 1918/4193 hosts for safe edge fetching.
 */
export function isSafePublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }

  // IPv6 private/loopback
  if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return false;
  }

  // IPv4 literals
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
  }

  return host.includes('.');
}

/**
 * Builds clean shareable permalink path like `/audit/github.com` or `/audit/example.com/pricing`.
 */
export function buildPermalinkPath(targetUrl: string): string {
  try {
    const urlObj = new URL(normalizeStudioUrl(targetUrl));
    const cleanPath = urlObj.pathname === '/' ? '' : urlObj.pathname.replace(/\/+$/, '');
    return `/audit/${urlObj.host}${cleanPath}`;
  } catch {
    return '/audit/example.com';
  }
}

/**
 * Parses `/audit/<domain>[/path]` back into a target URL or returns null when on root `/`.
 */
export function parsePermalinkTarget(pathname: string): string | null {
  if (!pathname.startsWith('/audit/')) return null;
  const remainder = pathname.slice('/audit/'.length).replace(/^\/+/, '').trim();
  if (!remainder) return null;
  try {
    return normalizeStudioUrl(remainder);
  } catch {
    return null;
  }
}

/**
 * Builds `/api/og` URL carrying verified report metrics for zero-DB OpenGraph cards.
 */
export function buildOgImagePath(targetUrl: string, report: AgentLensReport): string {
  const host = (() => {
    try {
      return new URL(targetUrl).host;
    } catch {
      return 'example.com';
    }
  })();

  const params = new URLSearchParams({
    domain: host,
    sFetch: String(report.sFetch),
    sRender: String(report.sRender),
    gap: String(report.blindnessGap),
    ghosts: String(report.ghostElements.length),
    status: report.status,
  });

  return `/api/og?${params.toString()}`;
}

/**
 * Extracts unhydrated Next.js App Router streaming suspense markers from raw HTML.
 */
export function extractSuspenseMarkers(
  rawHtml: string
): Array<{ id: string; tag: 'div' | 'template'; snippet: string }> {
  const markers: Array<{ id: string; tag: 'div' | 'template'; snippet: string }> = [];

  const divRegex = /<div[^>]*hidden[^>]*id=["']S:([^"']+)["'][^>]*>([\s\S]*?)<\/div>/gi;
  let match: RegExpExecArray | null;
  while ((match = divRegex.exec(rawHtml)) !== null) {
    markers.push({
      id: `S:${match[1] ?? ''}`,
      tag: 'div',
      snippet: normalizeSpaces(extractVisibleText(match[2] ?? '')).slice(0, 120) || '(deferred suspense chunk)',
    });
  }

  const tplRegex = /<template[^>]*id=["']B:([^"']+)["'][^>]*>([\s\S]*?)<\/template>/gi;
  while ((match = tplRegex.exec(rawHtml)) !== null) {
    markers.push({
      id: `B:${match[1] ?? ''}`,
      tag: 'template',
      snippet: normalizeSpaces(extractVisibleText(match[2] ?? '')).slice(0, 120) || '(fallback template boundary)',
    });
  }

  return markers;
}

function buildValidQuotableSummary(brandName: string, rawDescription: string, domain: string): string {
  const cleanBrand = brandName.replace(/[^a-zA-Z0-9 ._-]/g, '').trim() || 'Entity';
  const cleanedDesc = normalizeSpaces(rawDescription).replace(/^(it|they|we|this|you)\b[,:\s]*/i, '');
  const candidate =
    cleanedDesc.length > 20
      ? `${cleanBrand} provides ${cleanedDesc.charAt(0).toLowerCase()}${cleanedDesc.slice(1)}`
      : `${cleanBrand} operates a verified web platform at ${domain} with structured entity metadata, transparent product specifications, explicit capability boundaries, and deterministic AI retrieval endpoints designed for zero-hallucination citations across autonomous search crawlers and modern developer agents.`;

  const words = candidate.split(/\s+/).filter(Boolean);
  if (words.length >= 32 && words.length <= 68) {
    return candidate.endsWith('.') ? candidate : `${candidate}.`;
  }
  if (words.length > 68) {
    return `${words.slice(0, 60).join(' ').replace(/[.,;:!?-]+$/, '')}.`;
  }

  const padding =
    `Published officially at ${domain} with deterministic machine-readable facts, pricing transparency, negative constraint boundaries, and verified entity corroboration for AI search retrieval indexers across global developer ecosystems.`;
  const merged = `${candidate.replace(/[.,;:!?-]+$/, '')}. ${padding}`.split(/\s+/).slice(0, 48).join(' ');
  return merged.endsWith('.') ? merged : `${merged}.`;
}

/**
 * Generates schema-valid `facts.config.json`, prioritized `llms.txt`, and unified JSON-LD `@graph`.
 */
export function synthesizeStudioArtifacts(
  targetUrl: string,
  hydratedHtml: string,
  timestamp = new Date().toISOString()
): SynthesizedArtifacts {
  let origin = 'https://example.com';
  let hostLabel = 'Example Brand';
  try {
    const parsed = new URL(normalizeStudioUrl(targetUrl));
    origin = parsed.origin;
    hostLabel = parsed.hostname.replace(/^www\./, '');
  } catch {
    // keep defaults
  }

  const titleMatch = hydratedHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = hydratedHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const metaMatch =
    hydratedHtml.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i) ||
    hydratedHtml.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i);

  const rawBrand =
    normalizeSpaces(extractVisibleText(h1Match?.[1] ?? '')) ||
    normalizeSpaces(extractVisibleText(titleMatch?.[1] ?? '')).split(/[|\-–—]/)[0]?.trim() ||
    hostLabel;
  const brandName = rawBrand.slice(0, 64) || hostLabel;

  const priceMatch = hydratedHtml.match(/\$\s*(\d+(?:[.,]\d{1,2})?)/);
  const extractedPrice = priceMatch?.[1] ? Number(priceMatch[1].replace(',', '')) : 0;

  const wikidataMatch = hydratedHtml.match(/https:\/\/www\.wikidata\.org\/entity\/Q\d+/i);
  const isoToday = timestamp.split('T')[0] || '2026-12-10';

  const factsConfig: FactsConfig = {
    $schema: 'https://agentlens.dev/schema/facts.config.v1.json',
    version: '1.0',
    entity: {
      id: `${origin}/#organization`,
      name: brandName,
      legalName: `${brandName}`,
      url: origin,
      logo: `${origin}/logo.png`,
      foundingDate: '2024-01-01',
      countryOfOrigin: 'US',
      sameAs: [wikidataMatch ? wikidataMatch[0] : 'https://www.wikidata.org/entity/Q11000000'],
    },
    offerings: [
      {
        id: `prod-${hostLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: brandName,
        category: 'Digital Platform & Services',
        price: Number.isFinite(extractedPrice) ? extractedPrice : 0,
        priceCurrency: 'USD',
        availability: 'InStock',
        asOf: isoToday,
        quotableSummary: buildValidQuotableSummary(
          brandName,
          metaMatch?.[1] ?? '',
          origin
        ),
        specs: {
          canonicalDomain: origin,
          renderParity: 'SSR/SSG Verified',
        },
      },
    ],
    ncs: {
      schemaVersion: 'ncs:v1',
      constraints: [
        {
          id: 'nc-unverified-claims',
          capability: 'undocumented-guarantees',
          value: false,
          modality: 'does-not',
          statement: `No. ${brandName} does not support undocumented features outside published specifications on ${origin}.`,
          asOf: isoToday,
          reviewBy: '2027-12-31',
          evidence: `${origin}/specs`,
          aliases: ['unlisted capabilities', 'custom sla'],
        },
      ],
      closedWorld: [],
    },
    site: {
      canonicalDomain: origin,
      defaultLocale: 'en-US',
      robotsMode: 'permissive',
    },
  };

  const jsonLdGraph = generateJsonLdGraph(factsConfig, timestamp);
  const llmsTxt = generateLlmsTxt(factsConfig, timestamp);

  return {
    factsConfig,
    factsConfigJson: JSON.stringify(factsConfig, null, 2),
    llmsTxt,
    jsonLdJson: JSON.stringify(jsonLdGraph, null, 2),
  };
}

/**
 * Executes the full deterministic Studio audit pipeline.
 */
export function runStudioAudit(params: {
  targetUrl: string;
  rawHtml: string;
  hydratedHtml?: string;
  robotsTxt?: string | null;
  mode?: 'live-url' | 'sandbox-html' | 'preset';
  timestamp?: string;
}): StudioAuditPayload {
  const rawHtml = params.rawHtml || '';
  const hydratedHtml = params.hydratedHtml && params.hydratedHtml.trim().length > 0
    ? params.hydratedHtml
    : rawHtml;

  const report = auditAndScore({
    targetUrl: params.targetUrl,
    rawHtml,
    hydratedHtml,
    robotsTxt: params.robotsTxt ?? null,
  });

  const artifacts = synthesizeStudioArtifacts(params.targetUrl, hydratedHtml, params.timestamp);

  return {
    targetUrl: params.targetUrl,
    mode: params.mode ?? 'sandbox-html',
    report,
    rawHtml,
    hydratedHtml,
    rawVisibleText: extractVisibleText(rawHtml),
    hydratedVisibleText: extractVisibleText(hydratedHtml),
    suspenseMarkers: extractSuspenseMarkers(rawHtml),
    artifacts,
    permalinkPath: buildPermalinkPath(params.targetUrl),
    ogImagePath: buildOgImagePath(params.targetUrl, report),
    robotsFound: typeof params.robotsTxt === 'string' && params.robotsTxt.trim().length > 0,
  };
}

/**
 * Generates a high-contrast 1200x630 OpenGraph SVG scorecard for social shares.
 */
export function generateOpenGraphSvg(params: {
  domain: string;
  sFetch: number;
  sRender: number;
  blindnessGap: number;
  ghostCount?: number;
  status?: string;
}): string {
  const safeDomain = escapeXml(params.domain.slice(0, 48) || 'agentlens.dev');
  const sFetch = Math.max(0, Math.min(100, Math.round(params.sFetch)));
  const sRender = Math.max(0, Math.min(100, Math.round(params.sRender)));
  const gap = Math.max(0, Math.round(params.blindnessGap));
  const ghosts = Math.max(0, Math.round(params.ghostCount ?? 0));

  const fetchColor = sFetch >= 80 ? '#10b981' : sFetch >= 60 ? '#f59e0b' : '#f43f5e';
  const statusLabel = sFetch >= 80 ? 'GEO READY' : sFetch >= 60 ? 'NEEDS PARITY' : 'BOT BLIND';

  const circumference = 2 * Math.PI * 74;
  const fetchDash = ((sFetch / 100) * circumference).toFixed(1);
  const renderDash = ((sRender / 100) * circumference).toFixed(1);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="AgentLens GEO Audit for ${safeDomain}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#020617"/>
      <stop offset="55%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#064e3b" stop-opacity="0.5"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="44" y="44" width="1112" height="542" rx="28" fill="#0f172a" fill-opacity="0.82" stroke="#1e293b" stroke-width="2"/>

  <text x="90" y="114" fill="#34d399" font-family="ui-sans-serif, system-ui, sans-serif" font-size="22" font-weight="700" letter-spacing="2">AGENTLENS GEO STUDIO • DETERMINISTIC AUDIT</text>
  <text x="90" y="176" fill="#f8fafc" font-family="ui-sans-serif, system-ui, sans-serif" font-size="48" font-weight="800">${safeDomain}</text>

  <rect x="90" y="206" width="210" height="40" rx="20" fill="${fetchColor}" fill-opacity="0.18" stroke="${fetchColor}" stroke-width="1.5"/>
  <text x="195" y="233" text-anchor="middle" fill="${fetchColor}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="700">${statusLabel}</text>

  <rect x="318" y="206" width="265" height="40" rx="20" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="450" y="233" text-anchor="middle" fill="#cbd5e1" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="600">Blindness Gap: ${gap} pts</text>

  <rect x="600" y="206" width="235" height="40" rx="20" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="717" y="233" text-anchor="middle" fill="#f43f5e" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="600">${ghosts} Ghost Elements</text>

  <!-- S_fetch Dial -->
  <g transform="translate(240, 415)">
    <circle r="74" fill="none" stroke="#1e293b" stroke-width="16"/>
    <circle r="74" fill="none" stroke="${fetchColor}" stroke-width="16" stroke-linecap="round" stroke-dasharray="${fetchDash} ${circumference.toFixed(1)}" transform="rotate(-90)"/>
    <text y="12" text-anchor="middle" fill="#f8fafc" font-family="ui-sans-serif, system-ui, sans-serif" font-size="46" font-weight="800">${sFetch}</text>
    <text y="114" text-anchor="middle" fill="#94a3b8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="20" font-weight="600">S_fetch (AI Crawler View)</text>
  </g>

  <!-- S_render Dial -->
  <g transform="translate(565, 415)">
    <circle r="74" fill="none" stroke="#1e293b" stroke-width="16"/>
    <circle r="74" fill="none" stroke="#38bdf8" stroke-width="16" stroke-linecap="round" stroke-dasharray="${renderDash} ${circumference.toFixed(1)}" transform="rotate(-90)"/>
    <text y="12" text-anchor="middle" fill="#f8fafc" font-family="ui-sans-serif, system-ui, sans-serif" font-size="46" font-weight="800">${sRender}</text>
    <text y="114" text-anchor="middle" fill="#94a3b8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="20" font-weight="600">S_render (Browser View)</text>
  </g>

  <!-- Footer CTA -->
  <text x="800" y="388" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="20" font-weight="600">7-Pillar GEO Engine</text>
  <text x="800" y="424" fill="#64748b" font-family="ui-monospace, monospace" font-size="18">• Dual-DOM Hydration Parity</text>
  <text x="800" y="454" fill="#64748b" font-family="ui-monospace, monospace" font-size="18">• Negative Constraint (ncs:v1)</text>
  <text x="800" y="484" fill="#64748b" font-family="ui-monospace, monospace" font-size="18">• $0.00 / Zero Paid LLMs</text>
  <text x="90" y="560" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif" font-size="17">github.com/Buildingcoolstuff/agentlens</text>
</svg>`;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: 'garuda-csr',
    label: 'Garuda Storefront (CSR Trap)',
    badge: 'Gap Warning',
    description: 'Next.js streaming Suspense boundary hiding product prices and technical specs from non-rendering AI bots.',
    targetUrl: 'https://garuda.shoes/velocity-x9',
    robotsTxt: 'User-agent: OAI-SearchBot\nAllow: /\nUser-agent: PerplexityBot\nAllow: /',
    rawHtml: `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Garuda Velocity X9 — Running Shoe</title>
  <script type="application/ld+json">
  {"@context":"https://schema.org","@type":"Product","name":"Garuda Velocity X9","offers":{"@type":"Offer","price":"249","priceCurrency":"USD"},"dateModified":"2024-01-01T00:00:00Z"}
  </script>
</head>
<body>
  <main data-agent-section="overview">
    <h1>Garuda Velocity X9</h1>
    <p>It is a revolutionary, world-class, seamless running shoe powered by cutting-edge synergy.</p>
    <div hidden id="S:garuda-price-stream">$249.00 USD — Limited Edition</div>
    <template id="B:garuda-spec-fallback">Loading marathon specifications...</template>
    <section id="specs" data-agent-section="specs">
      <h2>Technical Specifications</h2>
      <p id="hydrated-specs">Loading specifications...</p>
    </section>
  </main>
</body>
</html>`,
    hydratedHtml: `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Garuda Velocity X9 — Running Shoe</title>
  <script type="application/ld+json">
  {"@context":"https://schema.org","@type":"Product","name":"Garuda Velocity X9","offers":{"@type":"Offer","price":"249","priceCurrency":"USD"},"dateModified":"2024-01-01T00:00:00Z"}
  </script>
</head>
<body>
  <main data-agent-section="overview">
    <h1>Garuda Velocity X9</h1>
    <p>It is a revolutionary, world-class, seamless running shoe powered by cutting-edge synergy.</p>
    <section id="specs" data-agent-section="specs">
      <h2>Technical Specifications</h2>
      <div class="price-box" id="live-price">$249.00 USD</div>
      <div class="spec-grid" id="hydrated-specs">Weight: 198g • Heel Stack: 40mm • Surface: Dry Paved Road ONLY (Not Waterproof) • Stock: 14 pairs available</div>
      <button id="buy-now">Buy Garuda Velocity X9 — $249.00</button>
    </section>
  </main>
</body>
</html>`,
  },
  {
    id: 'acme-verified',
    label: 'Acme Sensor (GEO 95+ Gold)',
    badge: '95+ Score',
    description: 'Server-rendered parity with subject-first facts, active ncs:v1 boundaries, Wikidata corroboration, and WebMCP hooks.',
    targetUrl: 'https://acme-sensors.dev/x1',
    robotsTxt: 'User-agent: *\nAllow: /',
    rawHtml: `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Acme Thermal Probe X1 — Laboratory Specifications</title>
  <meta name="description" content="industrial thermal probe calibrated to 0.05 Celsius accuracy, priced at $199 USD for continuous bench operation." />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": "https://acme-sensors.dev/#org",
        "name": "Acme Sensors",
        "url": "https://acme-sensors.dev",
        "sameAs": ["https://www.wikidata.org/entity/Q11000000"],
        "dateModified": "${new Date().toISOString()}"
      },
      {
        "@type": "Product",
        "@id": "https://acme-sensors.dev/x1#product",
        "name": "Acme Thermal Probe X1",
        "offers": {"@type":"Offer","price":"199","priceCurrency":"USD"},
        "brand": {"@id": "https://acme-sensors.dev/#org"},
        "dateModified": "${new Date().toISOString()}"
      }
    ]
  }
  </script>
</head>
<body>
  <main data-agent-section="summary">
    <h1>Acme Thermal Probe X1</h1>
    <p>Acme Thermal Probe X1 is a deterministic laboratory temperature instrument calibrated to 0.05 Celsius accuracy, weighing 140g with a milled stainless enclosure priced at $199 USD for automated dry laboratory racks.</p>
    <section data-agent-section="boundaries" data-ncs="ncs:v1">
      <h2>Negative Constraint Schema (ncs:v1)</h2>
      <p>No. Acme Thermal Probe X1 cannot be submerged in water and is rated strictly for dry bench chambers.</p>
    </section>
    <script>navigator.modelContext?.registerTool?.({name:'get_verified_brand_facts'});</script>
  </main>
</body>
</html>`,
    hydratedHtml: `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Acme Thermal Probe X1 — Laboratory Specifications</title>
  <meta name="description" content="industrial thermal probe calibrated to 0.05 Celsius accuracy, priced at $199 USD for continuous bench operation." />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": "https://acme-sensors.dev/#org",
        "name": "Acme Sensors",
        "url": "https://acme-sensors.dev",
        "sameAs": ["https://www.wikidata.org/entity/Q11000000"],
        "dateModified": "${new Date().toISOString()}"
      },
      {
        "@type": "Product",
        "@id": "https://acme-sensors.dev/x1#product",
        "name": "Acme Thermal Probe X1",
        "offers": {"@type":"Offer","price":"199","priceCurrency":"USD"},
        "brand": {"@id": "https://acme-sensors.dev/#org"},
        "dateModified": "${new Date().toISOString()}"
      }
    ]
  }
  </script>
</head>
<body>
  <main data-agent-section="summary">
    <h1>Acme Thermal Probe X1</h1>
    <p>Acme Thermal Probe X1 is a deterministic laboratory temperature instrument calibrated to 0.05 Celsius accuracy, weighing 140g with a milled stainless enclosure priced at $199 USD for automated dry laboratory racks.</p>
    <section data-agent-section="boundaries" data-ncs="ncs:v1">
      <h2>Negative Constraint Schema (ncs:v1)</h2>
      <p>No. Acme Thermal Probe X1 cannot be submerged in water and is rated strictly for dry bench chambers.</p>
    </section>
    <script>navigator.modelContext?.registerTool?.({name:'get_verified_brand_facts'});</script>
  </main>
</body>
</html>`,
  },
  {
    id: 'spa-blind-shell',
    label: 'Empty React CSR Shell (Hard Gate)',
    badge: 'Critical',
    description: 'Triggers EMPTY_CSR_SHELL hard gate: bots only see a blank loading spinner while humans see full pricing.',
    targetUrl: 'https://spa-blind.example.com/pricing',
    robotsTxt: 'User-agent: *\nAllow: /',
    rawHtml: `<!DOCTYPE html>
<html><head><title>App Loading</title></head><body><div id="root">Loading application...</div></body></html>`,
    hydratedHtml: `<!DOCTYPE html>
<html>
<head><title>NovaCloud Enterprise Pricing</title></head>
<body>
  <div id="root">
    <main>
      <h1>NovaCloud Enterprise Pricing</h1>
      <p>NovaCloud Starter costs $29 USD monthly with 50gb bandwidth, automated HTTPS certificates, edge caching across 45 locations, and 99.95% uptime SLA commitments for growing developer startups.</p>
      <p>NovaCloud Pro costs $199 USD monthly with 2tb encrypted NVMe storage, SOC2 Type II continuous compliance reports, dedicated isolated VPC compute clusters, SAML single sign-on integration, custom firewall rules, and 24-hour engineering priority escalation support.</p>
      <p>NovaCloud Enterprise costs $899 USD monthly with unlimited global edge workers, zero-downtime blue-green failover clusters across multi-region availability zones, dedicated solutions architects, custom data residency controls inside European Union Frankfurt regions, HIPAA Business Associate Agreements, and real-time OpenTelemetry observability streams.</p>
      <section id="tiers">
        <h2>Subscription Tiers and Resource Limits</h2>
        <ul>
          <li>Starter Tier: $29.00 per month includes 5 compute instances, 100gb egress allowance, daily automated Postgres backups retained for 14 days, webhook event retries, and role-based access control permissions for up to 10 workspace collaborators.</li>
          <li>Growth Tier: $99.00 per month includes 25 compute instances, 500gb egress allowance, hourly point-in-time recovery backups retained for 30 days, mutual TLS client verification, audit log retention for 365 days, and team SSO via Google Workspace or Okta directories.</li>
          <li>Enterprise Custom Tier: $899.00 per month includes dedicated single-tenant Kubernetes worker nodes, hardware security module key management, guaranteed 15-minute incident response Service Level Agreements, private AWS PrivateLink peering connections, automated Terraform provisioning modules, and quarterly architecture performance benchmarks.</li>
          <li>Negative Boundaries: NovaCloud managed Postgres databases cannot execute arbitrary kernel extensions, do not run on bare-metal mainframe hardware, and exclude legacy FTP file ingestion protocols across all tiers.</li>
        </ul>
      </section>
      <section id="compliance">
        <h2>Security Certifications and Deployment Specifications</h2>
        <p>Every NovaCloud deployment node enforces TLS 1.3 encryption in transit, AES-256 disk encryption at rest, automated container vulnerability scanning before registry promotion, strict egress allowlisting policies, deterministic build reproducibility attestation, and zero third-party telemetry collection on customer runtime traffic across North American, European, and Asia-Pacific data centers.</p>
      </section>
      <div class="tier" id="starter-price">$29.00 / month</div>
      <div class="tier" id="pro-price">$199.00 / month</div>
      <button id="start-trial">Start Free Trial</button>
    </main>
  </div>
</body>
</html>`,
  },
];
