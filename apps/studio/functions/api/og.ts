import type { PagesContext } from '../types.js';
import { generateOpenGraphSvg } from '../../src/engine/studioAudit.js';

export function handleOgApiRequest(request: Request): Response {
  const url = new URL(request.url);
  const domain = url.searchParams.get('domain') || 'agentlens.dev';
  const sFetch = Number(url.searchParams.get('sFetch') ?? '88');
  const sRender = Number(url.searchParams.get('sRender') ?? '92');
  const gap = Number(
    url.searchParams.get('gap') ?? Math.max(0, sRender - sFetch)
  );
  const ghosts = Number(url.searchParams.get('ghosts') ?? '0');

  const svg = generateOpenGraphSvg({
    domain,
    sFetch: Number.isFinite(sFetch) ? sFetch : 88,
    sRender: Number.isFinite(sRender) ? sRender : 92,
    blindnessGap: Number.isFinite(gap) ? gap : 0,
    ghostCount: Number.isFinite(ghosts) ? ghosts : 0,
  });

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=3600',
    },
  });
}

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleOgApiRequest(context.request);
};
