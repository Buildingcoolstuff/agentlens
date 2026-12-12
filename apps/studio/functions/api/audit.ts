import type { PagesContext } from '../types.js';
import { normalizeStudioUrl, runStudioAudit } from '../../src/engine/studioAudit.js';
import { fetchAndAuditPublicUrl } from '../../src/engine/edgeFetch.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/**
 * Shared edge handler for `/api/audit` (runs in Cloudflare Pages Functions AND Vite dev middleware).
 */
export async function handleAuditApiRequest(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  let rawInputUrl = reqUrl.searchParams.get('url') ?? '';

  if (request.method === 'POST') {
    try {
      const body = (await request.json()) as {
        url?: string;
        rawHtml?: string;
        hydratedHtml?: string;
        robotsTxt?: string;
      };
      if (typeof body.rawHtml === 'string' && body.rawHtml.trim().length > 0) {
        const target = body.url ? normalizeStudioUrl(body.url) : 'https://sandbox.agentlens.dev';
        const result = runStudioAudit({
          targetUrl: target,
          rawHtml: body.rawHtml,
          hydratedHtml: body.hydratedHtml,
          robotsTxt: body.robotsTxt,
          mode: 'sandbox-html',
        });
        return jsonResponse(result, 200);
      }
      if (typeof body.url === 'string') {
        rawInputUrl = body.url;
      }
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Invalid JSON request body.' },
        400
      );
    }
  }

  const fetched = await fetchAndAuditPublicUrl(rawInputUrl, 10000);
  if (!fetched.ok) {
    return jsonResponse(
      {
        error:
          fetched.status === 502
            ? `${fetched.error} Try pasting page HTML directly into Sandbox mode.`
            : fetched.error,
      },
      fetched.status
    );
  }

  return jsonResponse(fetched.payload, 200);
}

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};

export const onRequestPost = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};
