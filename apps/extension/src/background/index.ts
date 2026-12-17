/**
 * AgentLens Background Service Worker (background.ts)
 *
 * Handles fetching raw SSR HTML without CORS restrictions and coordinates
 * communication between popup and active content tabs.
 */

import { readResponseTextWithLimit } from '@agentlens/core';

const MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 512 * 1024;

function parseHttpUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('URL must be a non-empty string.');
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function isTrustedUiSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) {
    return false;
  }
  // Only extension pages (popup / DevTools panel) — never untrusted page content scripts
  if (sender.tab) {
    return false;
  }
  if (sender.url && !sender.url.startsWith(`chrome-extension://${chrome.runtime.id}/`)) {
    return false;
  }
  return true;
}

async function fetchTextGuarded(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number
): Promise<{ ok: boolean; status: number; statusText: string; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore cancel failure
      }
      return { ok: false, status: res.status, statusText: res.statusText, text: '' };
    }
    const text = await readResponseTextWithLimit(res, maxBytes);
    return { ok: true, status: res.status, statusText: res.statusText, text };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('AgentLens MV3 Background Worker initialized.');
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedUiSender(sender) || !message || typeof message !== 'object') {
    return false;
  }

  if (message.type === 'FETCH_RAW_HTML') {
    let safeUrl: string;
    try {
      safeUrl = parseHttpUrl(message.url);
    } catch (err) {
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : 'Invalid target URL.',
      });
      return false;
    }

    fetchTextGuarded(
      safeUrl,
      {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-CrawlerBot/1.0; +https://agentlens.dev)',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      15000,
      MAX_HTML_BYTES
    )
      .then((result) => {
        if (!result.ok) {
          sendResponse({
            success: false,
            status: result.status,
            error: `HTTP ${result.status} ${result.statusText}`.trim(),
          });
          return;
        }
        sendResponse({ success: true, html: result.text, status: result.status });
      })
      .catch((err) => {
        sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
      });

    return true; // Keep message channel open for async response
  }

  if (message.type === 'FETCH_ROBOTS') {
    let safeUrl: string;
    try {
      safeUrl = parseHttpUrl(message.url);
    } catch (err) {
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : 'Invalid robots.txt URL.',
      });
      return false;
    }

    fetchTextGuarded(
      safeUrl,
      { 'User-Agent': 'AgentLens-AuditBot/1.0' },
      6000,
      MAX_ROBOTS_BYTES
    )
      .then((result) => {
        if (!result.ok) {
          sendResponse({ success: false, status: result.status });
          return;
        }
        sendResponse({ success: true, robotsTxt: result.text });
      })
      .catch((err) => {
        sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
      });

    return true;
  }

  return false;
});
