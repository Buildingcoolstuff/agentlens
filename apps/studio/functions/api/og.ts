import { stripXmlControlChars } from '@agentlens/core';
import type { PagesContext } from '../types.js';
import { generateOpenGraphSvg } from '../../src/engine/studioAudit.js';

function parseOptionalScore(raw: string | null, fallback: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function handleOgApiRequest(request: Request): Response {
  const url = new URL(request.url);
  const rawDomain = url.searchParams.get('domain');
  const domain = stripXmlControlChars((rawDomain ?? '').trim()) || 'agentlens.dev';
  const sFetch = parseOptionalScore(url.searchParams.get('sFetch'), 88);
  const sRender = parseOptionalScore(url.searchParams.get('sRender'), 92);
  const gap = parseOptionalScore(url.searchParams.get('gap'), Math.max(0, sRender - sFetch));
  const ghosts = parseOptionalScore(url.searchParams.get('ghosts'), 0);

  const svg = generateOpenGraphSvg({
    domain,
    sFetch,
    sRender,
    blindnessGap: gap,
    ghostCount: ghosts,
  });

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleOgApiRequest(context.request);
};
