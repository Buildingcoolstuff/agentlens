import type { PagesContext } from '../types.js';
import {
  filterAndSortLeaderboard,
  getGeoBenchmarkSnapshot,
  type BenchmarkSortKey,
} from '../../src/engine/leaderboard.js';

const VALID_SORT_KEYS = new Set<BenchmarkSortKey>([
  'rank',
  'sFetch',
  'blindnessGap',
  'sRender',
  'domain',
]);

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

/**
 * Serverless API handler for `/api/leaderboard`:
 * Returns the live GEO 1000 benchmark index with optional category, failureTag, query, sort, and limit filters.
 */
export function handleLeaderboardApiRequest(request: Request): Response {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const reqUrl = new URL(request.url);
  const snapshot = getGeoBenchmarkSnapshot();

  const query = reqUrl.searchParams.get('q') ?? '';
  const category = reqUrl.searchParams.get('category') ?? 'All';
  const failureTag = reqUrl.searchParams.get('failure') ?? 'all';
  const rawSort = reqUrl.searchParams.get('sort') ?? 'rank';
  const sortBy: BenchmarkSortKey = VALID_SORT_KEYS.has(rawSort as BenchmarkSortKey)
    ? (rawSort as BenchmarkSortKey)
    : 'rank';

  const rawLimit = reqUrl.searchParams.get('limit');
  let limit = snapshot.entries.length;
  if (rawLimit && /^\d+$/.test(rawLimit.trim())) {
    limit = Math.max(1, Math.min(1000, Number(rawLimit.trim())));
  }

  const entries = filterAndSortLeaderboard(snapshot.entries, {
    query,
    category,
    failureTag,
    sortBy,
  }).slice(0, limit);

  return new Response(
    JSON.stringify({
      schemaVersion: snapshot.schemaVersion,
      generatedAt: snapshot.generatedAt,
      renderMode: snapshot.renderMode,
      stats: snapshot.stats,
      totalMatched: entries.length,
      entries,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=3600, s-maxage=3600',
        'X-Content-Type-Options': 'nosniff',
        ...corsHeaders(),
      },
    }
  );
}

export const onRequestOptions = async (): Promise<Response> => {
  return new Response(null, { status: 204, headers: corsHeaders() });
};

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleLeaderboardApiRequest(context.request);
};
