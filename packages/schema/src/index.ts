export * from './utils.js';
export * from './identity.js';
export * from './offerings.js';
export * from './ncs.js';
export * from './config.js';
export * from './report.js';
export * from './jsonSchema.js';

import type { NcsConstraint } from './ncs.js';
import { isValidIsoCalendarDate, startsWithBarePronoun } from './utils.js';

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validates whether an NCS constraint has expired past its reviewBy date.
 * Fails closed (`true`) on unparseable or invalid calendar reviewBy dates so invalid entries cannot bypass CI gates.
 */
export function isConstraintExpired(constraint: NcsConstraint, referenceDate: Date = new Date()): boolean {
  if (!isValidIsoCalendarDate(constraint.reviewBy)) {
    return true;
  }
  const expiry = new Date(constraint.reviewBy);
  if (Number.isNaN(expiry.getTime())) {
    return true;
  }
  return expiry.getTime() < referenceDate.getTime();
}

/**
 * Validates that a natural language statement adheres to polarity-first or subject-first principles.
 */
export function validateSubjectFirst(statement: string, brandOrProductNames: string[] = []): boolean {
  const trimmed = statement.trim();
  if (!trimmed) return false;
  // Polarity check: e.g. "No. The Garuda..."
  if (/^(no|never|none|not)\b/i.test(trimmed)) {
    return true;
  }
  // Named entity match with word-boundary / end-of-string guard (ignore empty strings)
  for (const name of brandOrProductNames) {
    const cleanName = name.trim();
    if (!cleanName) continue;
    const prefixRegex = new RegExp(`^${escapeRegExp(cleanName)}(?:\\b|\\s|$)`, 'i');
    if (prefixRegex.test(trimmed)) {
      return true;
    }
  }
  // Check that it doesn't start with bare pronouns
  return !startsWithBarePronoun(trimmed);
}
