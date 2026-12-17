import {
  buildShieldsEndpointJson,
  generateSvgBadge,
  generateUnavailableBadge,
  stripXmlControlChars,
  type BadgeStyle,
} from '@agentlens/core';
import type { PagesContext } from '../types.js';
import { fetchAndAuditPublicUrl } from '../../src/engine/edgeFetch.js';

const EDGE_CACHE_24H = 'public, max-age=86400, s-maxage=86400';

function normalizeStyle(raw: string | null): BadgeStyle {
  if (raw === 'flat-square' || raw === 'for-the-badge') return raw;
  return 'flat';
}

function svgResponse(svg: string, cacheControl: string, status = 200): Response {
  return new Response(svg, {
    status,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

function shieldsJsonResponse(payload: unknown, cacheControl: string, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Shared serverless handler for `/api/badge?domain=...` and `/score?url=...`.
 * Supports SVG output matching Shields.io colors (>=80 green, 60-79 yellow, <60 red)
 * as well as Shields.io Custom Endpoint JSON (`?format=shields`).
 */
export async function handleBadgeApiRequest(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  const targetInput =
    reqUrl.searchParams.get('url') ?? reqUrl.searchParams.get('domain') ?? '';
  const cleanLabel = stripXmlControlChars(reqUrl.searchParams.get('label') ?? 'GEO Readiness').trim();
  const label = cleanLabel.slice(0, 40) || 'GEO Readiness';
  const style = normalizeStyle(reqUrl.searchParams.get('style'));
  const metric = reqUrl.searchParams.get('metric') === 'sRender' ? 'sRender' : 'sFetch';
  const isShieldsJson =
    reqUrl.searchParams.get('format') === 'shields' ||
    reqUrl.searchParams.get('shields') === '1';

  // Preview score mode is permitted only when no third-party domain/url is asserted.
  const scoreParam = reqUrl.searchParams.get('score');
  if (scoreParam !== null && scoreParam.trim() !== '') {
    if (targetInput.trim() !== '') {
      const reason = 'score override disallowed';
      if (isShieldsJson) {
        return shieldsJsonResponse(
          { schemaVersion: 1, label, message: reason, color: 'lightgrey' },
          'no-store',
          400
        );
      }
      return svgResponse(generateUnavailableBadge(label, reason, style), 'no-store', 400);
    }

    const parsedScore = Number(scoreParam);
    if (!Number.isFinite(parsedScore)) {
      if (isShieldsJson) {
        return shieldsJsonResponse(
          { schemaVersion: 1, label, message: 'invalid score', color: 'lightgrey' },
          'no-store',
          400
        );
      }
      const svg = generateUnavailableBadge(label, 'invalid score', style);
      return svgResponse(svg, 'no-store', 400);
    }

    if (isShieldsJson) {
      return shieldsJsonResponse(buildShieldsEndpointJson(parsedScore, label), 'no-store');
    }
    return svgResponse(generateSvgBadge(parsedScore, { label, style }), 'no-store');
  }

  if (!targetInput.trim()) {
    if (isShieldsJson) {
      return shieldsJsonResponse(
        { schemaVersion: 1, label, message: 'missing url', color: 'lightgrey' },
        'no-store',
        400
      );
    }
    return svgResponse(generateUnavailableBadge(label, 'missing url', style), 'no-store', 400);
  }

  const fetched = await fetchAndAuditPublicUrl(targetInput, 10000);
  if (!fetched.ok) {
    const reason = fetched.status === 400 ? 'blocked' : 'unavailable';
    if (isShieldsJson) {
      return shieldsJsonResponse(
        { schemaVersion: 1, label, message: reason, color: 'lightgrey' },
        'no-store',
        200
      );
    }
    // Always return valid SVG on upstream failure so Markdown badges never show broken images
    return svgResponse(generateUnavailableBadge(label, reason, style), 'no-store', 200);
  }

  const score =
    metric === 'sRender'
      ? fetched.payload.report.sRender
      : fetched.payload.report.sFetch;

  if (isShieldsJson) {
    return shieldsJsonResponse(buildShieldsEndpointJson(score, label), EDGE_CACHE_24H);
  }

  return svgResponse(generateSvgBadge(score, { label, style }), EDGE_CACHE_24H);
}

export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleBadgeApiRequest(context.request);
};
