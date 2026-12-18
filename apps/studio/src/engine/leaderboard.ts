import rawSnapshot from '../data/geo1000Snapshot.json';

export type BenchmarkSortKey = 'rank' | 'sFetch' | 'blindnessGap' | 'sRender' | 'domain';

export interface BenchmarkEntry {
  rank: number;
  domain: string;
  name: string;
  category: string;
  url: string;
  sFetch: number;
  sRender: number;
  blindnessGap: number;
  status: string;
  ghostCount: number;
  hardGatesTriggered: string[];
  ruleIds: string[];
  failureTags: string[];
  dualDomRendered: boolean;
  renderedVia: string | null;
  pillars: {
    robots: number;
    renderParity: number;
    quotability: number;
    jsonld: number;
    entityFreshness: number;
    negativeBoundaries: number;
    continuity: number;
  };
  auditedAt: string;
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

export interface BenchmarkStats {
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

export interface SkippedBenchmarkDomain {
  domain: string;
  name: string;
  category: string;
  statusCode: number | null;
  error: string;
}

export interface BenchmarkSnapshot {
  schemaVersion: string;
  generatedAt: string;
  renderMode: string;
  stats: BenchmarkStats;
  entries: BenchmarkEntry[];
  skippedDomains: SkippedBenchmarkDomain[];
}

export interface LeaderboardFilterOptions {
  query?: string;
  category?: string;
  failureTag?: string;
  sortBy?: BenchmarkSortKey;
}

export const FAILURE_TAG_LABELS: Record<string, string> = {
  'suspense-trap': 'Suspense Traps',
  'csr-shell': 'CSR Blind Shell',
  'no-jsonld': 'Missing JSON-LD',
  'jsonld-parity': 'JSON-LD Parity',
  'no-wikidata': 'No Wikidata',
  'no-ncs': 'No NCS Bounds',
  'robots-blocked': 'Bots Blocked',
  'puffery-noise': 'Puffery Noise',
  'no-webmcp': 'No WebMCP',
};

export function getGeoBenchmarkSnapshot(): BenchmarkSnapshot {
  return rawSnapshot as BenchmarkSnapshot;
}

export function isLeaderboardPathname(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return clean === '/leaderboard';
}

export function filterAndSortLeaderboard(
  entries: BenchmarkEntry[],
  options: LeaderboardFilterOptions = {}
): BenchmarkEntry[] {
  const query = (options.query ?? '').trim().toLowerCase();
  const category = (options.category ?? 'All').trim();
  const failureTag = (options.failureTag ?? 'all').trim();
  const sortBy = options.sortBy ?? 'rank';

  const filtered = entries.filter((entry) => {
    if (category !== 'All' && entry.category !== category) {
      return false;
    }
    if (failureTag !== 'all' && !entry.failureTags.includes(failureTag)) {
      return false;
    }
    if (query) {
      const hay = `${entry.name} ${entry.domain} ${entry.category}`.toLowerCase();
      if (!hay.includes(query)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortBy === 'sFetch') {
      if (b.sFetch !== a.sFetch) return b.sFetch - a.sFetch;
    } else if (sortBy === 'blindnessGap') {
      if (b.blindnessGap !== a.blindnessGap) return b.blindnessGap - a.blindnessGap;
      if (a.sFetch !== b.sFetch) return a.sFetch - b.sFetch;
    } else if (sortBy === 'sRender') {
      if (b.sRender !== a.sRender) return b.sRender - a.sRender;
    } else if (sortBy === 'domain') {
      return a.domain.localeCompare(b.domain);
    }
    return a.rank - b.rank;
  });
}
