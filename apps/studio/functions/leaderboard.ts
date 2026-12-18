import { stripXmlControlChars } from '@agentlens/core';
import type { PagesContext } from './types.js';
import { getGeoBenchmarkSnapshot } from '../src/engine/leaderboard.js';

function escapeAttr(value: string): string {
  return stripXmlControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Cloudflare Pages Middleware on `/leaderboard`:
 * Injects GEO 1000 benchmark OpenGraph & Twitter preview tags.
 */
export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  const res = await context.next();
  const contentType = res.headers.get('Content-Type') || '';
  if (!contentType.includes('text/html')) {
    return res;
  }

  const reqUrl = new URL(context.request.url);
  const { stats } = getGeoBenchmarkSnapshot();
  const title = `AgentLens GEO 1000 Benchmark Leaderboard (${stats.auditedCount} Live Sites)`;
  const description = `Ecosystem Median S_fetch: ${stats.medianSFetch}/100 • Average Blindness Gap: ${stats.averageBlindnessGap} pts. Deterministic Dual-DOM AI Search readiness rankings.`;
  const ogImg = `${reqUrl.origin}/api/og?${new URLSearchParams({
    domain: 'GEO 1000 Benchmark Index',
    sFetch: String(stats.medianSFetch),
    sRender: String(stats.medianSRender),
    gap: String(stats.averageBlindnessGap),
    ghosts: String(
      stats.failureBreakdown.find((f) => f.tag === 'suspense-trap')?.count ?? 0
    ),
  }).toString()}`;

  const html = await res.text();
  const injectedHead = html
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeAttr(title)}</title>`)
    .replace(
      /<meta\s+property=["']og:title["'][^>]*>/i,
      () => `<meta property="og:title" content="${escapeAttr(title)}" />`
    )
    .replace(
      /<meta\s+property=["']og:description["'][^>]*>/i,
      () =>
        `<meta property="og:description" content="${escapeAttr(description)}" />\n    <meta property="og:image" content="${escapeAttr(ogImg)}" />\n    <meta name="twitter:image" content="${escapeAttr(ogImg)}" />`
    );

  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  return new Response(injectedHead, {
    status: res.status,
    headers,
  });
};
