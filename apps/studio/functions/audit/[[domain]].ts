import { stripXmlControlChars } from '@agentlens/core';
import type { PagesContext } from '../types.js';

function escapeAttr(value: string): string {
  return stripXmlControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseClampedIntParam(raw: string | null, fallback: number, min = 0, max = 100): string {
  if (!raw) return String(fallback);
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return String(fallback);
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) return String(fallback);
  return String(Math.max(min, Math.min(max, num)));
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
  const rawSeg = reqUrl.pathname.replace(/^\/audit\//, '').replace(/\/+$/, '');
  let domainSeg = rawSeg || 'example.com';
  try {
    domainSeg = decodeURIComponent(rawSeg) || 'example.com';
  } catch {
    domainSeg = rawSeg || 'example.com';
  }

  const sFetch = parseClampedIntParam(reqUrl.searchParams.get('sFetch'), 88, 0, 100);
  const sRender = parseClampedIntParam(reqUrl.searchParams.get('sRender'), 92, 0, 100);
  const gap = parseClampedIntParam(reqUrl.searchParams.get('gap'), 4, 0, 100);
  const ghosts = parseClampedIntParam(reqUrl.searchParams.get('ghosts'), 0, 0, 999);

  const title = `AgentLens GEO Audit: ${domainSeg} (S_fetch ${sFetch}/100)`;
  const description = `AI Crawler Readiness: ${sFetch}/100 | Browser View: ${sRender}/100 | Blindness Gap: ${gap} pts. Run free instant Dual-DOM inspection on AgentLens Studio.`;
  const ogImg = `${reqUrl.origin}/api/og?${new URLSearchParams({
    domain: domainSeg,
    sFetch,
    sRender,
    gap,
    ghosts,
  }).toString()}`;

  const html = await res.text();
  const injectedHead = html
    .replace(
      /<title>[\s\S]*?<\/title>/i,
      () => `<title>${escapeAttr(title)}</title>`
    )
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
