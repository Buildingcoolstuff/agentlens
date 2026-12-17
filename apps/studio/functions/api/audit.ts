import type { PagesContext } from '../types.js';
import { normalizeStudioUrl, runStudioAudit } from '../../src/engine/studioAudit.js';
import { fetchAndAuditPublicUrl } from '../../src/engine/edgeFetch.js';

const MAX_POST_BODY_BYTES = 2 * 1024 * 1024;

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(),
    },
  });
}

/**
 * Shared edge handler for `/api/audit` (runs in Cloudflare Pages Functions AND Vite dev middleware).
 */
export async function handleAuditApiRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const reqUrl = new URL(request.url);
  let rawInputUrl = reqUrl.searchParams.get('url') ?? '';

  if (request.method === 'POST') {
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_POST_BODY_BYTES) {
        return jsonResponse({ error: 'Request body exceeds 2 MB limit.' }, 413);
      }
    }

    try {
      const rawBodyText = await request.text();
      if (new TextEncoder().encode(rawBodyText).length > MAX_POST_BODY_BYTES) {
        return jsonResponse({ error: 'Request body exceeds 2 MB limit.' }, 413);
      }

      const body = JSON.parse(rawBodyText) as {
        url?: string;
        rawHtml?: string;
        hydratedHtml?: string;
        robotsTxt?: string;
      };
      if (typeof body.rawHtml === 'string' && body.rawHtml.trim().length > 0) {
        const target =
          typeof body.url === 'string' && body.url.trim().length > 0
            ? normalizeStudioUrl(body.url)
            : 'https://sandbox.agentlens.dev';
        const result = runStudioAudit({
          targetUrl: target,
          rawHtml: body.rawHtml,
          hydratedHtml: typeof body.hydratedHtml === 'string' ? body.hydratedHtml : undefined,
          robotsTxt: typeof body.robotsTxt === 'string' ? body.robotsTxt : undefined,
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

export const onRequestOptions = async (): Promise<Response> => {
  return new Response(null, { status: 204, headers: corsHeaders() });
};

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};

export const onRequestPost = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};
