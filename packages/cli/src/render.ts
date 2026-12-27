/**
 * Headless Browser Dual-DOM Runner (render.ts)
 *
 * Uses playwright-core to launch an installed browser (Google Chrome, Microsoft Edge,
 * or standard Chromium) without heavy binary downloads. Captures the fully evaluated
 * client-side hydrated DOM after hydration microtasks settle, enabling deterministic
 * dual-DOM diffing in the CLI (--render).
 */

import { isSafePublicHostname } from '@agentlens/core';
import { resolveAndValidateHostnameIps, type DnsLookupFn } from '@agentlens/core/build';
import type { Browser, BrowserContext, Page } from 'playwright-core';

export interface RenderOptions {
  /** Timeout in milliseconds for navigation and content extraction (default: 20000ms) */
  timeoutMs?: number;
  /** Explicit browser channel to try ('chrome' | 'msedge' | 'chromium') */
  channel?: 'chrome' | 'msedge' | 'chromium';
  /** Custom browser executable path */
  executablePath?: string;
  /** Navigation wait condition ('domcontentloaded' | 'load' | 'networkidle') (default: 'domcontentloaded') */
  waitUntil?: 'domcontentloaded' | 'load' | 'networkidle';
  /** Additional stabilization delay in ms after load to let framework hydration settle (default: 500ms) */
  settleDelayMs?: number;
  /** Custom user-agent header */
  userAgent?: string;
  /** Explicit opt-in to disable Chromium sandbox in locked-down CI/container environments */
  noSandbox?: boolean;
  /** Optional custom DNS resolver override (primarily for testing Playwright external host SSRF guards) */
  lookupFn?: DnsLookupFn;
}

export interface RenderResult {
  html: string;
  renderedVia: string;
  durationMs: number;
  success: boolean;
  error?: string;
}

/**
 * Resolves Chromium launch flags with sandbox enabled by default.
 * `--no-sandbox` requires an explicit opt-in via `options.noSandbox` or
 * `AGENTLENS_CHROMIUM_NO_SANDBOX=1` (never implicitly disabled under `CI=true`).
 */
export function resolveChromiumLaunchArgs(options?: Pick<RenderOptions, 'noSandbox'>): string[] {
  const useNoSandbox =
    options?.noSandbox === true || process.env.AGENTLENS_CHROMIUM_NO_SANDBOX === '1';

  return [
    ...(useNoSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    '--disable-dev-shm-usage',
    '--disable-gpu',
  ];
}

/**
 * Builds an SSRF-hardened Playwright request filter bound to the exact origin
 * (`protocol + hostname + port`) for local HTTP(S) targets or the exact `file:` URL,
 * blocking cross-port localhost subresources and private DNS-rebound external hosts.
 */
export function createRenderNetworkGuard(
  targetUrl: string,
  options?: Pick<RenderOptions, 'lookupFn'>
): (requestUrl: string) => Promise<boolean> {
  let targetParsed: URL | null = null;
  try {
    targetParsed = new URL(targetUrl);
  } catch {
    targetParsed = null;
  }

  const allowedLocalOrigin =
    targetParsed &&
    (targetParsed.protocol === 'http:' || targetParsed.protocol === 'https:') &&
    !targetParsed.username &&
    !targetParsed.password &&
    !isSafePublicHostname(targetParsed.hostname)
      ? targetParsed.origin.toLowerCase()
      : null;

  const validatedExternalHosts = new Map<string, Promise<boolean>>();

  const isAllowedExternalHost = (hostname: string): Promise<boolean> => {
    const key = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    const existing = validatedExternalHosts.get(key);
    if (existing) return existing;

    const promise = resolveAndValidateHostnameIps(hostname, {
      allowPrivate: false,
      lookupFn: options?.lookupFn,
    })
      .then(() => true)
      .catch(() => false);
    validatedExternalHosts.set(key, promise);
    return promise;
  };

  return async (requestUrl: string): Promise<boolean> => {
    try {
      const parsedReq = new URL(requestUrl);
      if (parsedReq.protocol === 'http:' || parsedReq.protocol === 'https:') {
        if (parsedReq.username || parsedReq.password) {
          return false;
        }
        if (allowedLocalOrigin !== null && parsedReq.origin.toLowerCase() === allowedLocalOrigin) {
          return true;
        }
        if (!isSafePublicHostname(parsedReq.hostname)) {
          return false;
        }
        return await isAllowedExternalHost(parsedReq.hostname);
      }
      if (
        parsedReq.protocol === 'data:' ||
        parsedReq.protocol === 'blob:' ||
        parsedReq.protocol === 'about:'
      ) {
        return true;
      }
      if (
        parsedReq.protocol === 'file:' &&
        targetParsed?.protocol === 'file:' &&
        parsedReq.href === targetParsed.href
      ) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };
}

/**
 * Attempts to launch a headless browser across candidate channels in sequence:
 * 1. Explicitly provided channel or executablePath
 * 2. 'chrome' (Google Chrome)
 * 3. 'msedge' (Microsoft Edge)
 * 4. Default Chromium (if installed via playwright)
 */
async function launchBrowser(options?: RenderOptions): Promise<{ browser: Browser; channelUsed: string }> {
  const nodeMajor = Number(process.versions.node.split('.')[0] || 0);
  if (nodeMajor < 20) {
    throw new Error(
      `Headless browser rendering requires Node.js >= 20 (detected v${process.versions.node}). Skip --render or upgrade Node.js.`
    );
  }

  // Lazy-load playwright-core so importing the CLI on older Node versions never triggers bootstrap process.exit(1)
  const { chromium } = await import('playwright-core');

  const launchArgs = resolveChromiumLaunchArgs(options);

  if (options?.executablePath) {
    const browser = await chromium.launch({
      headless: true,
      executablePath: options.executablePath,
      args: launchArgs,
    });
    return { browser, channelUsed: `custom:${options.executablePath}` };
  }

  const candidateChannels: Array<'chrome' | 'msedge' | undefined> = options?.channel
    ? [options.channel === 'chromium' ? undefined : options.channel]
    : ['chrome', 'msedge', undefined];

  let lastError: unknown;
  for (const channel of candidateChannels) {
    try {
      const browser = await chromium.launch({
        headless: true,
        channel,
        args: launchArgs,
      });
      return { browser, channelUsed: channel ?? 'chromium' };
    } catch (err) {
      lastError = err;
      // Continue to next candidate channel
    }
  }

  throw new Error(
    `No headless browser available. Attempted channels: ${candidateChannels.map((c) => c ?? 'chromium').join(', ')}. ` +
      `Install Google Chrome, Microsoft Edge, or run 'npx playwright install chromium'. Original error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
  );
}

/**
 * Renders a target URL or local file in a headless browser and returns the fully hydrated DOM HTML.
 */
export async function renderHydratedDom(url: string, options?: RenderOptions): Promise<RenderResult> {
  const startTime = Date.now();
  const timeout = options?.timeoutMs ?? 20000;
  const waitUntil = options?.waitUntil ?? 'domcontentloaded';
  const settleDelay = options?.settleDelayMs ?? 500;

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    const { browser: launchedBrowser, channelUsed } = await launchBrowser(options);
    browser = launchedBrowser;

    context = await browser.newContext({
      userAgent: options?.userAgent ?? 'Mozilla/5.0 (compatible; AgentLens-DualDOM/1.0; +https://agentlens.dev)',
      bypassCSP: false,
      ignoreHTTPSErrors: false,
    });

    page = await context.newPage();
    page.setDefaultTimeout(timeout);
    page.setDefaultNavigationTimeout(timeout);

    const allowRequest = createRenderNetworkGuard(url, { lookupFn: options?.lookupFn });

    await page.route('**/*', async (route) => {
      const allowed = await allowRequest(route.request().url());
      try {
        if (allowed) {
          await route.continue();
        } else {
          await route.abort('blockedbyclient');
        }
      } catch {
        // Page/route may already have closed on navigation timeout
      }
    });

    await page.goto(url, { waitUntil, timeout });

    // Allow framework hydration (React 18/19, Vue, Svelte, Next.js streaming) to settle
    if (settleDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleDelay));
    }

    const html = await page.content();
    const durationMs = Date.now() - startTime;

    return {
      html,
      renderedVia: channelUsed,
      durationMs,
      success: true,
    };
  } catch (err) {
    const durationMs = Date.now() - startTime;
    const errorMessage = err instanceof Error ? err.message : String(err);
    return {
      html: '',
      renderedVia: 'none',
      durationMs,
      success: false,
      error: errorMessage,
    };
  } finally {
    if (page) {
      try {
        await page.close();
      } catch {
        // ignore
      }
    }
    if (context) {
      try {
        await context.close();
      } catch {
        // ignore
      }
    }
    if (browser) {
      try {
        await browser.close();
      } catch {
        // ignore
      }
    }
  }
}
