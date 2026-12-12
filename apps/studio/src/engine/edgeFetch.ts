import {
  isSafePublicHostname,
  normalizeStudioUrl,
  runStudioAudit,
  type StudioAuditPayload,
} from './studioAudit.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; AgentLens-StudioBot/1.0; +https://agentlens.dev)';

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
      return {
        ok: false,
        status: 502,
        error: `Upstream returned HTTP ${htmlRes.status} (${htmlRes.statusText}).`,
      };
    }

    const rawHtml = await htmlRes.text();
    const robotsTxt = robotsRes && robotsRes.ok ? await robotsRes.text() : null;

    const payload = runStudioAudit({
      targetUrl,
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
      status: 502,
      error: `Could not fetch target URL: ${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
