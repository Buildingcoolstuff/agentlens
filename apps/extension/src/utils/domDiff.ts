/**
 * SSR vs Hydrated DOM Diff Analyzer & Next.js Patch Generator (domDiff.ts)
 *
 * Implements Issue #4: deterministically diffs raw server HTML (Bot View) vs
 * live hydrated DOM (Human View), flagging Next.js streaming Suspense traps
 * (id="S:..." / id="B:...") as well as missing prices, headings, and JSON-LD nodes.
 */

export type DiffHighlightKind = 'suspense' | 'price' | 'heading' | 'jsonld';

export interface DiffCodeLine {
  lineNumber: number;
  text: string;
  highlighted: boolean;
  reasons: DiffHighlightKind[];
}

export interface DomDiffSummary {
  suspenseIds: string[];
  missingPrices: string[];
  missingHeadings: string[];
  rawJsonLdCount: number;
  hydratedJsonLdCount: number;
  missingJsonLdCount: number;
  rawLines: DiffCodeLine[];
  hydratedLines: DiffCodeLine[];
}

const PRICE_REGEX = /(?:[$₹€£]\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:USD|EUR|GBP|INR))/gi;
const SUSPENSE_ID_REGEX = /\bid=["']([SB]:[^"']+)["']/gi;
const HEADING_REGEX = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi;
const JSON_LD_REGEX = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

function stripTags(htmlFragment: string): string {
  return htmlFragment.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function collectUniqueMatches(input: string, pattern: RegExp, extractor: (m: RegExpExecArray) => string): string[] {
  const seen = new Set<string>();
  const copy = new RegExp(pattern.source, pattern.flags);
  let m: RegExpExecArray | null;
  while ((m = copy.exec(input)) !== null) {
    const val = extractor(m).trim();
    if (val) seen.add(val);
  }
  return Array.from(seen);
}

function formatReadableHtmlLines(html: string, maxLines = 180): string[] {
  const normalized = html
    .replace(/>\s*</g, '>\n<')
    .replace(/\r\n?/g, '\n')
    .trim();

  if (!normalized) return [];
  const rawLines = normalized.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0);
  if (rawLines.length <= maxLines) {
    return rawLines;
  }

  // Keep important structural lines when truncating very large pages
  const kept: string[] = [];
  for (const line of rawLines) {
    const isPriority =
      SUSPENSE_ID_REGEX.test(line) ||
      PRICE_REGEX.test(line) ||
      /<(h[1-3]|script[^>]*ld\+json|title|meta)/i.test(line);
    SUSPENSE_ID_REGEX.lastIndex = 0;
    PRICE_REGEX.lastIndex = 0;
    if (isPriority || kept.length < maxLines) {
      kept.push(line);
    }
    if (kept.length >= maxLines) break;
  }
  return kept;
}

function annotateLines(
  lines: string[],
  missingPricesSet: Set<string>,
  missingHeadingsSet: Set<string>,
  highlightJsonLd: boolean
): DiffCodeLine[] {
  return lines.map((line, index) => {
    const reasons: DiffHighlightKind[] = [];
    const lower = line.toLowerCase();

    if (/\bid=["'][sb]:/i.test(line)) {
      reasons.push('suspense');
    }

    for (const price of missingPricesSet) {
      if (line.includes(price)) {
        reasons.push('price');
        break;
      }
    }

    for (const heading of missingHeadingsSet) {
      if (heading.length >= 3 && lower.includes(heading.toLowerCase())) {
        reasons.push('heading');
        break;
      }
    }

    if (highlightJsonLd && lower.includes('application/ld+json')) {
      reasons.push('jsonld');
    }

    return {
      lineNumber: index + 1,
      text: line,
      highlighted: reasons.length > 0,
      reasons,
    };
  });
}

/**
 * Computes structural SSR vs Hydrated DOM diff annotations for the DevTools Inspector.
 */
export function extractDomDiffAnalysis(rawHtml: string, hydratedHtml: string): DomDiffSummary {
  const combined = `${rawHtml}\n${hydratedHtml}`;

  const suspenseIds = collectUniqueMatches(combined, SUSPENSE_ID_REGEX, (m) => m[1] ?? '');

  const rawPrices = new Set(
    collectUniqueMatches(rawHtml, PRICE_REGEX, (m) => m[0] ?? '').map((p) => p.replace(/\s+/g, ' '))
  );
  const hydratedPrices = collectUniqueMatches(hydratedHtml, PRICE_REGEX, (m) => m[0] ?? '').map((p) =>
    p.replace(/\s+/g, ' ')
  );
  const missingPrices = hydratedPrices.filter((p) => !rawPrices.has(p));

  const rawHeadings = new Set(
    collectUniqueMatches(rawHtml, HEADING_REGEX, (m) => stripTags(m[1] ?? '')).map((h) => h.toLowerCase())
  );
  const hydratedHeadings = collectUniqueMatches(hydratedHtml, HEADING_REGEX, (m) => stripTags(m[1] ?? ''));
  const missingHeadings = hydratedHeadings.filter((h) => !rawHeadings.has(h.toLowerCase()));

  const rawJsonLdBlocks = collectUniqueMatches(rawHtml, JSON_LD_REGEX, (m) => m[1] ?? '');
  const hydratedJsonLdBlocks = collectUniqueMatches(hydratedHtml, JSON_LD_REGEX, (m) => m[1] ?? '');
  const missingJsonLdCount = Math.max(0, hydratedJsonLdBlocks.length - rawJsonLdBlocks.length);

  const missingPriceSet = new Set(missingPrices);
  const missingHeadingSet = new Set(missingHeadings);

  const rawFormatted = formatReadableHtmlLines(rawHtml);
  const hydratedFormatted = formatReadableHtmlLines(hydratedHtml);

  const rawLines = annotateLines(rawFormatted, missingPriceSet, missingHeadingSet, false);
  const hydratedLines = annotateLines(
    hydratedFormatted,
    missingPriceSet,
    missingHeadingSet,
    missingJsonLdCount > 0 || rawJsonLdBlocks.length === 0 && hydratedJsonLdBlocks.length > 0
  );

  return {
    suspenseIds,
    missingPrices,
    missingHeadings,
    rawJsonLdCount: rawJsonLdBlocks.length,
    hydratedJsonLdCount: hydratedJsonLdBlocks.length,
    missingJsonLdCount,
    rawLines,
    hydratedLines,
  };
}

/**
 * Generates a copy/download-ready Next.js Server Component SSR patch fixing detected blindspots.
 */
export function generateNextJsPatch(analysis: DomDiffSummary, targetUrl: string): string {
  const sampleHeading = analysis.missingHeadings[0] ?? 'Product Overview & Specifications';
  const samplePrice = analysis.missingPrices[0] ?? '$99.00 USD';
  const origin = (() => {
    try {
      return new URL(targetUrl).origin;
    } catch {
      return 'https://example.com';
    }
  })();

  const trapComment =
    analysis.suspenseIds.length > 0
      ? `// Fixes ${analysis.suspenseIds.length} Next.js streaming Suspense boundary trap(s): ${analysis.suspenseIds.slice(0, 4).join(', ')}\n`
      : '';

  const jsonLdScript =
    analysis.missingJsonLdCount > 0 || analysis.rawJsonLdCount === 0
      ? `      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: ${JSON.stringify(sampleHeading)},
            url: ${JSON.stringify(targetUrl || origin)},
            offers: {
              '@type': 'Offer',
              price: ${JSON.stringify(samplePrice.replace(/[^\d.]/g, '') || '99.00')},
              priceCurrency: 'USD',
              availability: 'https://schema.org/InStock',
            },
          }),
        }}
      />\n`
      : '';

  return `${trapComment}// app/components/AgentSsrFacts.tsx (Next.js App Router Server Component — zero "use client")
export async function AgentSsrFacts() {
  return (
    <section data-agent-section="verified-ssr-facts">
${jsonLdScript}      <h1>${sampleHeading}</h1>
      <p data-agent-fact="price">Official Price: ${samplePrice}</p>
    </section>
  );
}
`;
}
