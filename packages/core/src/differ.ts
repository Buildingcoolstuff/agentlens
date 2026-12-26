/**
 * Dual-DOM Hydration Blindspot Engine (differ.ts)
 *
 * Compares raw initial HTML (what non-rendering AI bots see) with
 * hydrated HTML (what browser-based users see).
 *
 * Detects:
 *  - Next.js App Router Streaming Suspense Traps (<div hidden id="S:...">, <template id="B:...">)
 *  - Ghost Elements (prices, headings, specs present in hydrated DOM but missing in raw HTML)
 *  - 3-Gram Shingle Jaccard Similarity and Numeric/Currency Token Recall
 */

import type { GhostElement, DeductionSeverity } from '@agentlens/schema';
import {
  analyzeRawHtmlForDiffLinear,
  extractMainContentLinear,
  extractVisibleElementsLinear,
  extractVisibleTextLinear,
} from './html.js';

export interface HydrationDiffResult {
  rawWordCount: number;
  hydratedWordCount: number;
  blockRecall: number; // 0.0 to 1.0 (weighted recall of visible text)
  jaccardSimilarity: number; // 0.0 to 1.0 (3-gram shingle overlap)
  numericTokenRecall: number; // 0.0 to 1.0
  ghostElements: GhostElement[];
  suspenseTrapsCount: number;
  hasSuspenseTraps: boolean;
  isEmptyCsrShell: boolean;
  mainContainerSelector: string;
}

// Currency symbols and numerical formats
const CURRENCY_OR_NUMERIC_SOURCE =
  '(?:(?:[\\$₹€£¥₩₪₫฿]|(?:\\b(?:r\\$|chf)\\b))\\s*\\d+(?:[.,]\\d+)?|\\b\\d+(?:[.,]\\d+)?\\s*(?:usd|eur|inr|gbp|cad|aud|jpy|chf|brl|cny|sek|nok|krw|nzd|sgd|hkd|pln|zar|try|ils|zł|kr|%|kg|g|lbs|oz|km|miles|mph|fps|ms|sec|min|hours|gb|tb|mb|mah|wh|v|w|cm|mm|m)\\b)';
const CURRENCY_OR_NUMERIC_REGEX = new RegExp(CURRENCY_OR_NUMERIC_SOURCE, 'gi');
const CURRENCY_OR_NUMERIC_TEST_REGEX = new RegExp(CURRENCY_OR_NUMERIC_SOURCE, 'i');

/**
 * Strips script, style, head, title, template, hidden elements, comments, and HTML tags in O(N) time,
 * returning entity-decoded normalized visible text.
 */
export function extractVisibleText(html: string): string {
  return extractVisibleTextLinear(html);
}

/**
 * Isolates the primary content container (<main>, [role="main"], <article>, or <body>) in O(N) time.
 */
export function extractMainContent(html: string): { content: string; selector: string } {
  return extractMainContentLinear(html);
}

/**
 * Tokenizes text into lowercase alphanumeric words.
 */
export function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9₹$€£¥₩₪₫฿%.-]+/)
    .filter((w) => w.length > 1);
}

/**
 * Extracts 3-gram shingles from word tokens.
 */
export function create3Grams(tokens: string[]): Set<string> {
  const shingles = new Set<string>();
  for (let i = 0; i <= tokens.length - 3; i++) {
    const shingle = `${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`;
    shingles.add(shingle);
  }
  return shingles;
}

/**
 * Computes Jaccard Similarity between two sets of shingles.
 */
export function computeJaccard(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 && setB.size === 0) return 1.0;
  if (setA.size === 0 || setB.size === 0) return 0.0;

  let intersectionSize = 0;
  for (const item of setA) {
    if (setB.has(item)) {
      intersectionSize++;
    }
  }

  const unionSize = setA.size + setB.size - intersectionSize;
  return unionSize > 0 ? intersectionSize / unionSize : 0.0;
}

/**
 * Robust CSS selector builder that produces valid CSS selectors for any
 * class names (including Tailwind classes with slashes or brackets) and numeric IDs.
 */
export function buildCssSelector(el: { tag: string; id?: string; className?: string }): string {
  if (el.id) {
    if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(el.id)) {
      return `#${el.id}`;
    }
    return `[id="${el.id.replace(/["\\]/g, '\\$&')}"]`;
  }
  if (el.className) {
    const firstClass = el.className.trim().split(/\s+/)[0];
    if (firstClass) {
      if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(firstClass)) {
        return `${el.tag}.${firstClass}`;
      }
      return `${el.tag}[class~="${firstClass.replace(/["\\]/g, '\\$&')}"]`;
    }
  }
  return el.tag;
}

/**
 * Dual-DOM Differ Core
 */
export function diffDualDOM(rawHtml: string, hydratedHtml: string): HydrationDiffResult {
  // 1. Single-pass O(N) analysis of raw HTML: suspense traps, primary text & full visible text
  const rawAnalysis = analyzeRawHtmlForDiffLinear(rawHtml);
  const ghostElements: GhostElement[] = [];
  const suspenseChunks = rawAnalysis.suspenseChunks;
  const suspenseTrapsCount = suspenseChunks.length;

  for (const chunk of suspenseChunks) {
    if (chunk.kind === 'div') {
      const trappedContent = extractVisibleText(chunk.innerHtml);
      if (trappedContent.length > 0) {
        ghostElements.push({
          selector: `div[hidden][id="S:${chunk.id}"]`,
          text: trappedContent.slice(0, 120),
          category: 'suspense-trap',
          severity: 'critical',
          reason: `Content trapped in Next.js streaming hidden div id="S:${chunk.id}". Non-rendering AI bots discard hidden elements.`,
        });
      }
    } else {
      ghostElements.push({
        selector: `template[id="B:${chunk.id}"]`,
        text: `Streaming fallback template id="B:${chunk.id}"`,
        category: 'suspense-trap',
        severity: 'high',
        reason: `Unhydrated Next.js streaming template fallback. Crawlers without JS execution cannot unpack template tags.`,
      });
    }
  }

  // 2. Isolate hydrated primary container & extract stripped visible text
  const hydratedMain = extractMainContent(hydratedHtml);

  const rawText = rawAnalysis.rawMainText;
  const hydratedText = extractVisibleText(hydratedMain.content);
  const rawVisibleFullText = rawAnalysis.rawVisibleFullText;
  const hydratedVisibleFullText =
    hydratedMain.selector === 'html' ? hydratedText : extractVisibleText(hydratedHtml);

  const rawTokens = tokenizeWords(rawText);
  const hydratedTokens = tokenizeWords(hydratedText);

  const rawSet = new Set(rawTokens);

  // 3. Shingle Jaccard
  const rawShingles = create3Grams(rawTokens);
  const hydratedShingles = create3Grams(hydratedTokens);
  const jaccard = computeJaccard(rawShingles, hydratedShingles);

  // 4. Weighted Word Token Recall
  let matchedTokens = 0;
  for (const token of hydratedTokens) {
    if (rawSet.has(token)) {
      matchedTokens++;
    }
  }
  const blockRecall = hydratedTokens.length > 0 ? matchedTokens / hydratedTokens.length : 1.0;

  // 5. Numeric & Currency Token Recall (computed strictly from visible stripped text)
  const rawNumericMatches = rawVisibleFullText.match(CURRENCY_OR_NUMERIC_REGEX) || [];
  const hydratedNumericMatches = hydratedVisibleFullText.match(CURRENCY_OR_NUMERIC_REGEX) || [];

  const rawNumericSet = new Set(rawNumericMatches.map((m) => m.toLowerCase().replace(/\s+/g, '')));
  let matchedNumeric = 0;
  for (const match of hydratedNumericMatches) {
    const norm = match.toLowerCase().replace(/\s+/g, '');
    if (rawNumericSet.has(norm)) {
      matchedNumeric++;
    }
  }
  const numericTokenRecall =
    hydratedNumericMatches.length > 0 ? matchedNumeric / hydratedNumericMatches.length : 1.0;

  // 6. Extract Ghost Elements from hydrated DOM that are missing in raw visible HTML
  const hydratedElements = extractVisibleElementsLinear(hydratedMain.content);

  for (const el of hydratedElements) {
    const snippet = el.text.slice(0, 100);
    if (!rawVisibleFullText.includes(el.text) && !rawText.includes(snippet)) {
      const selector = buildCssSelector(el);

      let category: GhostElement['category'] = 'spec';
      let severity: DeductionSeverity = 'medium';

      if (CURRENCY_OR_NUMERIC_TEST_REGEX.test(el.text)) {
        category = 'price';
        severity = 'critical';
      } else if (['h1', 'h2', 'h3'].includes(el.tag)) {
        category = 'heading';
        severity = 'high';
      } else if (['button', 'a'].includes(el.tag)) {
        category = 'cta';
        severity = 'medium';
      }

      if (!ghostElements.some((g) => g.selector === selector && g.text === snippet)) {
        ghostElements.push({
          selector,
          text: snippet,
          category,
          severity,
          reason: `Element exists in hydrated browser DOM but was omitted from the initial SSR HTML stream.`,
        });
      }
    }
  }

  // Check for Empty CSR Shell condition
  // e.g. raw words < 120 while hydrated >= 300
  const isEmptyCsrShell = rawTokens.length < 120 && hydratedTokens.length >= 300;

  return {
    rawWordCount: rawTokens.length,
    hydratedWordCount: hydratedTokens.length,
    blockRecall: Math.max(0, Math.min(1, blockRecall)),
    jaccardSimilarity: Math.max(0, Math.min(1, jaccard)),
    numericTokenRecall: Math.max(0, Math.min(1, numericTokenRecall)),
    ghostElements: ghostElements.slice(0, 50), // Cap at 50 most relevant ghosts
    suspenseTrapsCount,
    hasSuspenseTraps: suspenseTrapsCount > 0,
    isEmptyCsrShell,
    mainContainerSelector: hydratedMain.selector,
  };
}
