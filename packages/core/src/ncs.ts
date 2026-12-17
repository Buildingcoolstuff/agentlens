/**
 * Deterministic Negative Constraint Guard (ncs.ts)
 *
 * Enforces explicit non-capabilities, forbidden claims, and closed-world
 * boundaries defined in facts.config.json (ncs:v1).
 *
 * Zero hallucination, zero LLM variance: purely deterministic keyword,
 * polarity, alias, and closed-world set membership matching.
 */

import type {
  NcsConstraint,
  NcsClosedWorld,
  NegativeConstraintSchemaV1Type,
  NcsAuditSummary,
} from '@agentlens/schema';
import { isConstraintExpired } from '@agentlens/schema';

export type ClaimVerificationStatus = 'supported' | 'contradicted' | 'unknown';

export interface ClaimVerificationResult {
  status: ClaimVerificationStatus;
  claim: string;
  matchedConstraint?: NcsConstraint;
  matchedClosedWorld?: NcsClosedWorld;
  reason: string;
  confidence: number; // 1.0 for deterministic rule matches
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NEGATION_CUES =
  '(?:not|no|never|cannot|can\'t|couldn\'t|isn\'t|aren\'t|doesn\'t|does\\s+not|don\'t|do\\s+not|won\'t|will\\s+not|lacks?|without|non[-\\s]?)';

function isTermNegatedAt(normClaim: string, term: string): { matched: boolean; negated: boolean } {
  const escaped = escapeRegExp(term);
  const boundaryPattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'gi');

  let match: RegExpExecArray | null;
  let anyMatch = false;
  let allNegated = true;

  while ((match = boundaryPattern.exec(normClaim)) !== null) {
    anyMatch = true;
    // Check leading separator offset inside match[0]
    const leadingNonAlnum = /^[a-z0-9]/i.test(match[0]) ? 0 : 1;
    const termStart = match.index + leadingNonAlnum;
    const windowBefore = normClaim.slice(Math.max(0, termStart - 45), termStart);
    // Stop negation window at clause boundaries (punctuation like '.', ';', ',', 'but')
    const currentClause = windowBefore.split(/[.,;]|(?:\bbut\b)/).pop() ?? windowBefore;
    const hasNegation = new RegExp(`(?:^|\\b)${NEGATION_CUES}\\s*(?:\\w+\\s+){0,3}$`, 'i').test(
      currentClause
    );
    if (!hasNegation) {
      allNegated = false;
    }
  }

  return { matched: anyMatch, negated: anyMatch && allNegated };
}

/**
 * Checks an array of NCS constraints for expired reviewBy dates.
 */
export function auditNcsConstraints(
  ncs: NegativeConstraintSchemaV1Type,
  referenceDate: Date = new Date()
): NcsAuditSummary {
  const expired: string[] = [];

  for (const c of ncs.constraints) {
    if (isConstraintExpired(c, referenceDate)) {
      expired.push(c.id);
    }
  }

  const activeCount = ncs.constraints.length - expired.length;
  const hasExpired = expired.length > 0;

  return {
    totalConstraints: ncs.constraints.length,
    expiredConstraints: expired,
    activeConstraints: activeCount,
    hasExpiredConstraints: hasExpired,
    reviewStatus: hasExpired ? 'expired' : 'valid',
  };
}

/**
 * Verifies an arbitrary natural language claim string deterministically
 * against the declared Negative Constraints and Closed World boundaries.
 */
export function verifyClaimAgainstNcs(
  claim: string,
  ncs: NegativeConstraintSchemaV1Type
): ClaimVerificationResult {
  const normClaim = claim.toLowerCase().trim();
  let firstSupported: ClaimVerificationResult | null = null;

  // 1. Check ALL Negative Constraints so a valid support on #1 never hides a contradiction on #2
  for (const constraint of ncs.constraints) {
    const terms = [
      constraint.capability.toLowerCase(),
      ...constraint.aliases.map((a) => a.toLowerCase()),
    ].filter((t) => t.trim().length > 0);

    for (const term of terms) {
      const check = isTermNegatedAt(normClaim, term);
      if (!check.matched) continue;

      if (!check.negated) {
        return {
          status: 'contradicted',
          claim,
          matchedConstraint: constraint,
          reason: `Claim contradicts negative constraint [${constraint.id}]: "${constraint.statement}". Evidence: ${constraint.evidence}`,
          confidence: 1.0,
        };
      }

      if (!firstSupported) {
        firstSupported = {
          status: 'supported',
          claim,
          matchedConstraint: constraint,
          reason: `Claim correctly reflects negative constraint [${constraint.id}]: "${constraint.statement}"`,
          confidence: 1.0,
        };
      }
    }
  }

  if (firstSupported) {
    return firstSupported;
  }

  // 2. Check Closed World Declarations
  for (const cw of ncs.closedWorld) {
    const normalizedMembers = cw.members.map((m) => m.toLowerCase());
    const classLower = cw.class.toLowerCase();

    if (normClaim.includes(classLower)) {
      const foundMember = normalizedMembers.some((m) => isTermNegatedAt(normClaim, m).matched);
      if (!foundMember) {
        return {
          status: 'contradicted',
          claim,
          matchedClosedWorld: cw,
          reason: `Exhaustive closed world [${cw.class}] strictly permits only: [${cw.members.join(', ')}].`,
          confidence: 1.0,
        };
      }
    }
  }

  return {
    status: 'unknown',
    claim,
    reason: 'Claim does not match any known negative constraint boundaries or closed-world sets.',
    confidence: 0.5,
  };
}
