import {
  readResponseTextWithLimit,
  safeFetchWithGuards,
} from '@agentlens/core';
import {
  isSafePublicHostname,
  normalizeStudioUrl,
  runStudioAudit,
  type StudioAuditPayload,
} from './studioAudit.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; AgentLens-StudioBot/1.0; +https://agentlens.dev)';
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 256 * 1024;

export type EdgeFetchResult =
  | { ok: true; payload: StudioAuditPayload }
  | { ok: false; status: number; error: string };

/**
 * Shared SSRF-safe public URL fetcher and deterministic 7-pillar auditor.
 * Used identically by `/api/audit`, `/api/badge`, and `/score`.
 */
export async function fetchAndAuditPublicUrl(
  rawInputUrl: string,
  timeoutMs = 10000
): Promise<EdgeFetchResult> {
  let targetUrl: string;
  try {
    targetUrl = normalizeStudioUrl(rawInputUrl);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : 'Invalid URL parameter.',
    };
  }

  const parsedTarget = new URL(targetUrl);
  if (!isSafePublicHostname(parsedTarget.hostname)) {
    return {
      ok: false,
      status: 400,
      error:
        'Private, localhost, or internal IP hostnames cannot be fetched from the public Edge Auditor. Use Sandbox HTML mode locally instead.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const [{ response: htmlRes, finalUrl }, robotsOutcome] = await Promise.all([
      safeFetchWithGuards(targetUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
        maxRedirects: 3,
        timeoutMs,
        allowPrivate: false,
        signal: controller.signal,
      }),
      safeFetchWithGuards(`${parsedTarget.origin}/robots.txt`, {
        headers: { 'User-Agent': USER_AGENT },
        maxRedirects: 2,
        timeoutMs,
        allowPrivate: false,
        signal: controller.signal,
      }).catch(() => null),
    ]);

    if (!htmlRes.ok) {
      try {
        await htmlRes.body?.cancel();
      } catch {
        // ignore cancel failure
      }
      return {
        ok: false,
        status: 502,
        error: `Upstream returned HTTP ${htmlRes.status} (${htmlRes.statusText}).`,
      };
    }

    const rawHtml = await readResponseTextWithLimit(htmlRes, MAX_HTML_BYTES);
    let robotsTxt: string | null = null;
    if (robotsOutcome?.response.ok) {
      try {
        robotsTxt = await readResponseTextWithLimit(robotsOutcome.response, MAX_ROBOTS_BYTES);
      } catch {
        robotsTxt = null;
      }
    } else if (robotsOutcome) {
      try {
        await robotsOutcome.response.body?.cancel();
      } catch {
        // ignore cancel failure
      }
    }

    const payload = runStudioAudit({
      targetUrl: finalUrl,
      rawHtml,
      hydratedHtml: rawHtml,
      robotsTxt,
      mode: 'live-url',
    });

    return { ok: true, payload };
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `Target server timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : err instanceof Error
          ? err.message
          : String(err);

    return {
      ok: false,
      status: message.includes('cannot be fetched') ? 400 : 502,
      error: `Could not fetch target URL: ${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
