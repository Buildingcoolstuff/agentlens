import type { PagesContext } from '../types.js';
import {
  isSafePublicHostname,
  normalizeStudioUrl,
  runStudioAudit,
} from '../../src/engine/studioAudit.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; AgentLens-StudioBot/1.0; +https://agentlens.dev)';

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

  let targetUrl: string;
  try {
    targetUrl = normalizeStudioUrl(rawInputUrl);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Invalid URL parameter.' },
      400
    );
  }

  const parsedTarget = new URL(targetUrl);
  if (!isSafePublicHostname(parsedTarget.hostname)) {
    return jsonResponse(
      {
        error:
          'Private, localhost, or internal IP hostnames cannot be fetched from the public Edge Auditor. Use Sandbox HTML mode locally instead.',
      },
      400
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const [htmlRes, robotsRes] = await Promise.all([
      fetch(targetUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
        redirect: 'follow',
        signal: controller.signal,
      }),
      fetch(`${parsedTarget.origin}/robots.txt`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: controller.signal,
      }).catch(() => null),
    ]);

    if (!htmlRes.ok) {
      return jsonResponse(
        {
          error: `Upstream returned HTTP ${htmlRes.status} (${htmlRes.statusText}). Try pasting page HTML directly into Sandbox mode.`,
        },
        502
      );
    }

    const rawHtml = await htmlRes.text();
    const robotsTxt = robotsRes && robotsRes.ok ? await robotsRes.text() : null;

    const result = runStudioAudit({
      targetUrl,
      rawHtml,
      hydratedHtml: rawHtml,
      robotsTxt,
      mode: 'live-url',
    });

    return jsonResponse(result, 200);
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? 'Target server timed out after 10 seconds.'
        : err instanceof Error
          ? err.message
          : String(err);

    return jsonResponse(
      {
        error: `Could not fetch target URL: ${message}`,
      },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};

export const onRequestPost = async (context: PagesContext): Promise<Response> => {
  return handleAuditApiRequest(context.request);
};
