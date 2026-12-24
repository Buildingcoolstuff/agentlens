export interface FailureTagMetadata {
  label: string;
  ruleIds: string[];
}

export declare const FAILURE_TAG_META: Record<string, FailureTagMetadata>;

export interface BenchmarkEntryInput {
  domain: string;
  name: string;
  category: string;
  sFetch: number;
  sRender: number;
  blindnessGap: number;
  failureTags: string[];
  dualDomRendered: boolean;
}

export interface RankedBenchmarkEntry extends BenchmarkEntryInput {
  rank: number;
}

export interface SkippedDomainEntry {
  domain: string;
  reason?: string;
}

export interface FailureBreakdownItem {
  tag: string;
  label: string;
  count: number;
  pct: number;
}

export interface CategoryBreakdownItem {
  category: string;
  count: number;
  medianSFetch: number;
  averageBlindnessGap: number;
}

export interface LeaderboardStats {
  catalogTarget: number;
  auditedCount: number;
  skippedCount: number;
  dualDomCount: number;
  medianSFetch: number;
  averageSFetch: number;
  medianSRender: number;
  averageSRender: number;
  medianBlindnessGap: number;
  averageBlindnessGap: number;
  failureBreakdown: FailureBreakdownItem[];
  categoryBreakdown: CategoryBreakdownItem[];
}

export interface LeaderboardSnapshotInput {
  generatedAt: string;
  stats: LeaderboardStats;
  entries: RankedBenchmarkEntry[];
  skippedDomains: SkippedDomainEntry[];
}

export declare function extractFailureTags(ruleIds?: string[]): string[];
export declare function computeMedian(values: number[]): number;
export declare function sortAndRankEntries(entries: BenchmarkEntryInput[]): RankedBenchmarkEntry[];
export declare function computeLeaderboardStats(
  entries: RankedBenchmarkEntry[],
  skippedDomains?: SkippedDomainEntry[],
  catalogTarget?: number
): LeaderboardStats;
export declare function generateLeaderboardMarkdown(snapshot: LeaderboardSnapshotInput): string;
