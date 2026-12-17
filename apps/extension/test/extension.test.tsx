// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getTargetTab,
  isRestrictedBrowserUrl,
  sendMessageWithAutoInject,
} from '../src/utils/tabMessaging.js';
import { extractDomDiffAnalysis, generateNextJsPatch } from '../src/utils/domDiff.js';
import { DomDiffInspector } from '../src/components/DomDiffInspector.js';
import { App } from '../src/popup/App.js';
import {
  createZipBuffer,
  validateExtensionDist,
  validateStoreAssets,
} from '../scripts/package-extension.mjs';

const RAW_NEXTJS_SSR = `<!doctype html>
<html>
  <head><title>Garuda Product</title></head>
  <body>
    <main>
      <template id="B:0"></template>
      <div hidden id="S:1">Loading offer...</div>
    </main>
  </body>
</html>`;

const HYDRATED_DOM = `<!doctype html>
<html>
  <head>
    <title>Garuda Product</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Garuda Velocity X9"}</script>
  </head>
  <body>
    <main>
      <h1>Garuda Velocity X9</h1>
      <p>Official price: $199.00 USD in stock.</p>
    </main>
  </body>
</html>`;

describe('@agentlens/extension — Chrome MV3 Enhancements & Packaging (Issues #4, #19, #40)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('auto-injects content.js via chrome.scripting when an existing tab has no listener (Issue #19)', async () => {
    expect(isRestrictedBrowserUrl('chrome://extensions')).toBe(true);
    expect(isRestrictedBrowserUrl('edge://settings')).toBe(true);
    expect(isRestrictedBrowserUrl('https://garuda.dev')).toBe(false);

    let sendCalls = 0;
    const executedScripts: Array<{ target: { tabId: number }; files: string[] }> = [];

    (globalThis as { chrome?: unknown }).chrome = {
      devtools: { inspectedWindow: { tabId: 77 } },
      tabs: {
        get: async (id: number) => ({ id, url: 'https://garuda.dev/pricing', title: 'Garuda Pricing' }),
        query: async () => [],
        sendMessage: async (_tabId: number, _msg: unknown) => {
          sendCalls += 1;
          if (sendCalls === 1) {
            throw new Error('Could not establish connection. Receiving end does not exist.');
          }
          return { html: HYDRATED_DOM, url: 'https://garuda.dev/pricing' };
        },
      },
      scripting: {
        executeScript: async (details: { target: { tabId: number }; files: string[] }) => {
          executedScripts.push(details);
          return [];
        },
      },
    };

    const tab = await getTargetTab();
    expect(tab?.id).toBe(77);

    const domRes = await sendMessageWithAutoInject<{ html: string }>(77, { type: 'GET_DOM' });
    expect(domRes.html).toContain('Garuda Velocity X9');
    expect(sendCalls).toBe(2);
    expect(executedScripts).toEqual([{ target: { tabId: 77 }, files: ['content.js'] }]);
  });

  it('highlights Next.js Suspense traps (id=S:/B:), missing prices, headings, JSON-LD, and exports SSR patch (Issue #4)', () => {
    const analysis = extractDomDiffAnalysis(RAW_NEXTJS_SSR, HYDRATED_DOM);

    expect(analysis.suspenseIds).toContain('B:0');
    expect(analysis.suspenseIds).toContain('S:1');
    expect(analysis.missingPrices).toContain('$199.00');
    expect(analysis.missingHeadings).toContain('Garuda Velocity X9');
    expect(analysis.rawJsonLdCount).toBe(0);
    expect(analysis.hydratedJsonLdCount).toBe(1);
    expect(analysis.missingJsonLdCount).toBe(1);
    expect(analysis.rawLines.some((l) => l.highlighted && l.reasons.includes('suspense'))).toBe(true);
    expect(analysis.hydratedLines.some((l) => l.highlighted && l.reasons.includes('price'))).toBe(true);
    expect(analysis.hydratedLines.some((l) => l.highlighted && l.reasons.includes('jsonld'))).toBe(true);

    const patch = generateNextJsPatch(analysis, 'https://garuda.dev/pricing');
    expect(patch).toContain('AgentSsrFacts');
    expect(patch).toContain('S:1');
    expect(patch).toContain('$199.00');
    expect(patch).toContain('application/ld+json');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(DomDiffInspector, {
          rawHtml: RAW_NEXTJS_SSR,
          hydratedHtml: HYDRATED_DOM,
          targetUrl: 'https://garuda.dev/pricing',
        })
      );
    });

    expect(container.textContent).toContain('Suspense Traps (S:/B:): 2');
    expect(container.textContent).toContain('Missing Prices: 1');
    expect(container.textContent).toContain('Raw Server HTML (AI Bot View)');
    expect(container.textContent).toContain('Live Hydrated DOM (Human Browser View)');
    expect(container.querySelectorAll('[data-highlighted="true"]').length).toBeGreaterThanOrEqual(3);

    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Export Patch')
    );
    expect(exportBtn).toBeDefined();

    act(() => {
      exportBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('Generated Next.js Server Component SSR Patch');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('mounts DevTools App with auto-injected DOM recovery and shows Dual-DOM Diff tab', async () => {
    let getDomCount = 0;
    const injected: string[][] = [];

    (globalThis as { chrome?: unknown }).chrome = {
      devtools: { inspectedWindow: { tabId: 99 } },
      tabs: {
        get: async () => ({ id: 99, url: 'https://garuda.dev/x9', title: 'Garuda X9' }),
        query: async () => [{ id: 99, url: 'https://garuda.dev/x9', title: 'Garuda X9' }],
        sendMessage: async (_id: number, msg: { type: string }) => {
          if (msg.type === 'GET_DOM') {
            getDomCount += 1;
            if (getDomCount === 1) {
              throw new Error('Receiving end does not exist');
            }
            return { html: HYDRATED_DOM, url: 'https://garuda.dev/x9' };
          }
          if (msg.type === 'SCRAPE_PAGE_FACTS') {
            return {
              title: 'Garuda X9',
              h1: 'Garuda Velocity X9',
              metaDesc: '',
              prices: ['$199.00'],
              platform: 'Next.js',
              url: 'https://garuda.dev/x9',
            };
          }
          return {};
        },
      },
      scripting: {
        executeScript: async (req: { files: string[] }) => {
          injected.push(req.files);
          return [];
        },
      },
      runtime: {
        sendMessage: async (msg: { type: string }) => {
          if (msg.type === 'FETCH_RAW_HTML') {
            return { success: true, html: RAW_NEXTJS_SSR, status: 200 };
          }
          return { success: true, robotsTxt: 'User-agent: *\nAllow: /\n' };
        },
      },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(App, { isDevToolsPanel: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(injected).toEqual([['content.js']]);
    expect(container.textContent).toContain('DevTools Dual-DOM Inspector');
    expect(container.querySelector('[data-testid="dom-diff-inspector"]')).not.toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('validates MV3 manifest, creates valid PKZIP archives, and verifies store assets (Issue #40)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-ext-val-'));
    try {
      // Invalid MV2 manifest should fail validation
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({
          manifest_version: 2,
          name: 'Legacy',
          version: '1.0.0',
          description: 'Old',
          browser_action: {},
        })
      );
      const invalid = validateExtensionDist(tmpDir);
      expect(invalid.valid).toBe(false);
      expect(invalid.errors.some((e: string) => e.includes('manifest_version must be 3'))).toBe(true);
      expect(invalid.errors.some((e: string) => e.includes('browser_action'))).toBe(true);

      // Pure-Node ZIP archive check
      const zipBuf = createZipBuffer([
        { name: 'manifest.json', data: '{"manifest_version":3}' },
        { name: 'icons/icon16.png', data: Buffer.from([1, 2, 3]) },
      ]);
      // Verify local header signature PK\x03\x04 and end-of-central-dir PK\x05\x06
      expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50);
      expect(zipBuf.includes(Buffer.from('manifest.json', 'utf8'))).toBe(true);
      expect(zipBuf.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);

      // Validate Chrome Web Store screenshots & promo assets exist with exact pixel dimensions
      const storeDir = path.resolve(__dirname, '../store-assets');
      const assetsCheck = validateStoreAssets(storeDir);
      expect(assetsCheck.errors).toEqual([]);
      expect(assetsCheck.valid).toBe(true);

      // Security checks on extension URLs, JSX patch escaping, and MV3 CSP/PNG validation
      expect(isRestrictedBrowserUrl('file:///etc/passwd')).toBe(true);
      expect(isRestrictedBrowserUrl('https://chromewebstore.google.com/detail/foo')).toBe(true);

      const xssPatch = generateNextJsPatch(
        {
          suspenseIds: ['S:1 */ alert(1) /*'],
          missingPrices: ['$1,299.00'],
          missingHeadings: ['Acme {Widget} </script>'],
          rawJsonLdCount: 0,
          hydratedJsonLdCount: 1,
          missingJsonLdCount: 1,
          rawLines: [],
          hydratedLines: [],
        },
        'https://acme.example.com'
      );
      expect(xssPatch).toContain('\\\\u003c/script\\\\u003e');
      expect(xssPatch).toContain('<h1>{"Acme {Widget} </script>"}</h1>');

      const cspTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-ext-csp-'));
      try {
        fs.writeFileSync(
          path.join(cspTmpDir, 'manifest.json'),
          JSON.stringify({
            manifest_version: 3,
            name: 'Unsafe',
            version: '1.0.0',
            description: 'Test',
            content_security_policy: {
              extension_pages: "script-src 'self' 'unsafe-inline' https://evil.com",
            },
          })
        );
        const badCsp = validateExtensionDist(cspTmpDir);
        expect(badCsp.valid).toBe(false);
        expect(badCsp.errors.some((e: string) => e.includes('CSP'))).toBe(true);
      } finally {
        fs.rmSync(cspTmpDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
