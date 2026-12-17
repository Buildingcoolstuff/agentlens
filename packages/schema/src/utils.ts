import { z } from 'zod';

export const BARE_PRONOUNS = new Set([
  'it', 'they', 'we', 'this', 'he', 'she', 'these', 'those', 'its', 'their', 'our', 'you',
]);

const UNICODE_WHITESPACE_REGEX =
  /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+/g;

export function countWords(text: string): number {
  return text.replace(UNICODE_WHITESPACE_REGEX, ' ').trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Checks whether a sentence begins with a standalone bare pronoun (handling quotes/contractions like "They're").
 */
export function startsWithBarePronoun(text: string): boolean {
  const normalized = text.replace(UNICODE_WHITESPACE_REGEX, ' ').trim().replace(/^[\s"'“‘(\[]+/, '');
  const firstWord = normalized.split(/[\s.,;:!?'"’)\]]+/)[0]?.toLowerCase() ?? '';
  return firstWord ? BARE_PRONOUNS.has(firstWord) : false;
}

/**
 * Validates both YYYY-MM-DD syntax and real calendar validity (rejects e.g. 2026-02-30 or 2026-13-45).
 */
export function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [yStr, mStr, dStr] = dateStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(utc.getTime()) &&
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() + 1 === month &&
    utc.getUTCDate() === day
  );
}

/**
 * Restricts URL fields strictly to http:// or https:// (blocking javascript:, data:, file:, etc.).
 */
export function isHttpOrHttpsUrl(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function createHttpUrlSchema(message = 'Must be a valid http:// or https:// URL') {
  return z.string().url(message).refine(isHttpOrHttpsUrl, { message });
}
