import type { PagesContext } from '../types.js';

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Cloudflare Pages Middleware on `/audit/*` permalinks:
 * Injects dynamic OpenGraph & Twitter Card metadata so shared `/audit/<domain>` links
 * render custom social preview cards cleanly on Twitter/X, LinkedIn, and Slack.
 */
export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  const res = await context.next();
  const contentType = res.headers.get('Content-Type') || '';
  if (!contentType.includes('text/html')) {
    return res;
  }

  const reqUrl = new URL(context.request.url);
  const domainSeg = reqUrl.pathname.replace(/^\/audit\//, '').replace(/\/+$/, '') || 'example.com';
  const sFetch = reqUrl.searchParams.get('sFetch') ?? '88';
  const sRender = reqUrl.searchParams.get('sRender') ?? '92';
  const gap = reqUrl.searchParams.get('gap') ?? '4';

  const title = `AgentLens GEO Audit: ${domainSeg} (S_fetch ${sFetch}/100)`;
  const description = `AI Crawler Readiness: ${sFetch}/100 | Browser View: ${sRender}/100 | Blindness Gap: ${gap} pts. Run free instant Dual-DOM inspection on AgentLens Studio.`;
  const ogImg = `${reqUrl.origin}/api/og?${new URLSearchParams({
    domain: domainSeg,
    sFetch,
    sRender,
    gap,
  }).toString()}`;

  const html = await res.text();
  const injectedHead = html
    .replace(
      /<title>[\s\S]*?<\/title>/i,
      `<title>${escapeAttr(title)}</title>`
    )
    .replace(
      /<meta\s+property=["']og:title["'][^>]*>/i,
      `<meta property="og:title" content="${escapeAttr(title)}" />`
    )
    .replace(
      /<meta\s+property=["']og:description["'][^>]*>/i,
      `<meta property="og:description" content="${escapeAttr(description)}" />\n    <meta property="og:image" content="${escapeAttr(ogImg)}" />\n    <meta name="twitter:image" content="${escapeAttr(ogImg)}" />`
    );

  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  return new Response(injectedHead, {
    status: res.status,
    headers,
  });
};
