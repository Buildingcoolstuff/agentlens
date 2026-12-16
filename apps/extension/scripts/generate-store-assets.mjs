import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORE_DIR = path.resolve(__dirname, '../store-assets');
const CLI_PKG = path.resolve(__dirname, '../../../packages/cli/package.json');

const require = createRequire(CLI_PKG);
const { chromium } = require('playwright-core');

function marqueeBannerHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
  body { margin: 0; width: 1280px; height: 800px; background: radial-gradient(circle at 20% 20%, #064e3b 0%, #020617 60%); color: #f8fafc; display: flex; align-items: center; justify-content: space-between; padding: 64px 72px; overflow: hidden; }
  .left { max-width: 620px; }
  .pill { display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 999px; background: rgba(16, 185, 129, 0.16); border: 1px solid rgba(16, 185, 129, 0.45); color: #34d399; font-weight: 700; font-size: 14px; letter-spacing: 0.04em; text-transform: uppercase; }
  h1 { font-size: 58px; line-height: 1.08; margin: 22px 0 18px; font-weight: 800; letter-spacing: -0.025em; }
  h1 span { color: #34d399; }
  p { font-size: 21px; line-height: 1.5; color: #cbd5e1; margin: 0 0 32px; }
  .badges { display: flex; gap: 14px; flex-wrap: wrap; }
  .badge { background: rgba(15, 23, 42, 0.85); border: 1px solid #334155; padding: 10px 16px; border-radius: 10px; font-size: 15px; font-weight: 600; color: #e2e8f0; }
  .card { width: 470px; background: #0f172a; border: 1px solid #1e293b; border-radius: 22px; padding: 28px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.65); }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 16px; }
  .score { padding: 20px; border-radius: 14px; text-align: center; }
  .score.bad { background: rgba(244, 63, 94, 0.12); border: 1px solid rgba(244, 63, 94, 0.45); color: #fb7185; }
  .score.good { background: rgba(14, 165, 233, 0.12); border: 1px solid rgba(14, 165, 233, 0.45); color: #38bdf8; }
  .score-num { font-size: 46px; font-weight: 900; margin: 6px 0; }
  .ghost { margin-top: 18px; padding: 14px 16px; border-radius: 12px; background: rgba(239, 68, 68, 0.14); border: 1px dashed #ef4444; color: #fecdd3; font-size: 14px; font-family: ui-monospace, monospace; }
</style>
</head>
<body>
  <div class="left">
    <div class="pill">Open-Source MV3 Extension • Zero LLM Cost</div>
    <h1>See What <span>AI Search Bots</span> Miss on Your Site.</h1>
    <p>Compare raw SSR HTML vs live Chrome DOM in real time. Catch Next.js Suspense traps, highlight Ghost Elements, and export 1-click fixes.</p>
    <div class="badges">
      <div class="badge">Dual-DOM Diff Inspector</div>
      <div class="badge">Neon Ghost Overlay</div>
      <div class="badge">7-Pillar GEO Scorer</div>
    </div>
  </div>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:16px;color:#f1f5f9;">AgentLens Dual-Score Readout</strong>
      <span style="padding:4px 10px;border-radius:999px;background:rgba(244,63,94,0.2);color:#fda4af;font-size:12px;font-weight:700;">Gap: ΔS = 38 pts</span>
    </div>
    <div class="row">
      <div class="score bad">
        <div style="font-size:13px;font-weight:600;">S_fetch (AI Crawler)</div>
        <div class="score-num">54<span style="font-size:16px;opacity:0.7;">/100</span></div>
        <div style="font-size:12px;">OAI-SearchBot View</div>
      </div>
      <div class="score good">
        <div style="font-size:13px;font-weight:600;">S_render (Browser)</div>
        <div class="score-num">92<span style="font-size:16px;opacity:0.7;">/100</span></div>
        <div style="font-size:12px;">Human DOM View</div>
      </div>
    </div>
    <div class="ghost">
      [SUSPENSE TRAP] &lt;div hidden id="S:1"&gt;<br/>
      Hidden in raw SSR: $199.00 USD Pricing Card &amp; Product JSON-LD
    </div>
  </div>
</body>
</html>`;
}

function smallPromoTileHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
  body { margin: 0; width: 440px; height: 280px; background: linear-gradient(135deg, #020617 0%, #064e3b 100%); color: #f8fafc; padding: 28px; display: flex; flex-direction: column; justify-content: space-between; }
  .tag { display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(16, 185, 129, 0.22); border: 1px solid rgba(52, 211, 153, 0.5); color: #6ee7b7; font-size: 11px; font-weight: 700; width: fit-content; }
  h1 { margin: 8px 0; font-size: 32px; font-weight: 800; letter-spacing: -0.02em; }
  p { margin: 0; font-size: 14px; color: #cbd5e1; line-height: 1.45; }
  .bar { display: flex; gap: 10px; font-size: 12px; font-weight: 700; }
  .box { flex: 1; padding: 10px; border-radius: 10px; text-align: center; background: rgba(15,23,42,0.85); border: 1px solid #334155; }
</style>
</head>
<body>
  <div>
    <span class="tag">CHROME MV3 • GEO AUDITOR</span>
    <h1>AgentLens</h1>
    <p>Reveal AI crawler blindspots, Suspense traps &amp; missing prices in 1 click.</p>
  </div>
  <div class="bar">
    <div class="box" style="color:#34d399;border-color:rgba(16,185,129,0.5);">S_fetch vs S_render</div>
    <div class="box" style="color:#fb7185;border-color:rgba(244,63,94,0.5);">SSR Diff Inspector</div>
  </div>
</body>
</html>`;
}

function screenshotPopupHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
  body { margin: 0; width: 1280px; height: 800px; background: #020617; color: #e2e8f0; display: flex; gap: 36px; padding: 44px; }
  .webpage { flex: 1; background: #0f172a; border: 1px solid #1e293b; border-radius: 18px; padding: 36px; position: relative; }
  .ghost-box { margin-top: 28px; padding: 24px; border: 2px dashed #ef4444; background: rgba(239, 68, 68, 0.09); border-radius: 14px; position: relative; }
  .ghost-tag { position: absolute; top: -14px; left: 16px; background: #ef4444; color: #fff; font-size: 12px; font-weight: 800; padding: 3px 10px; border-radius: 6px; }
  .popup { width: 410px; background: #0b1120; border: 1px solid #334155; border-radius: 18px; padding: 22px; display: flex; flex-direction: column; gap: 14px; box-shadow: 0 25px 60px rgba(0,0,0,0.65); }
  .scores { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .sc { padding: 16px; border-radius: 12px; text-align: center; }
  .pillar { padding: 10px 14px; border-radius: 10px; background: #0f172a; border: 1px solid #1e293b; display: flex; justify-content: space-between; font-size: 13px; }
</style>
</head>
<body>
  <div class="webpage">
    <div style="font-size:13px;color:#94a3b8;margin-bottom:18px;">https://garuda.shoes/velocity-x9</div>
    <h1 style="font-size:38px;margin:0 0 12px;">Garuda Velocity X9</h1>
    <p style="font-size:17px;color:#cbd5e1;max-width:540px;line-height:1.5;">Carbon-plated marathon trainer built for 42km endurance.</p>
    <div class="ghost-box">
      <div class="ghost-tag">GHOST ELEMENT: PRICE (MISSING IN RAW SSR HTML)</div>
      <div style="font-size:30px;font-weight:800;color:#f8fafc;">$199.00 USD — In Stock</div>
      <div style="font-size:14px;color:#fda4af;margin-top:6px;">Hydrated dynamically via client-side fetch(); invisible to non-rendering AI search crawlers.</div>
    </div>
    <div class="ghost-box" style="margin-top:24px;">
      <div class="ghost-tag">GHOST ELEMENT: SUSPENSE TRAP (id="S:1")</div>
      <div style="font-size:15px;color:#e2e8f0;">Technical Specs Table deferred inside &lt;Suspense fallback={...}&gt;</div>
    </div>
  </div>
  <div class="popup">
    <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #1e293b;padding-bottom:12px;">
      <div>
        <div style="font-weight:800;font-size:17px;">AgentLens</div>
        <div style="font-size:11px;color:#94a3b8;">GEO &amp; Agentic Web Engine</div>
      </div>
      <span style="padding:4px 10px;border-radius:999px;background:rgba(16,185,129,0.2);color:#34d399;font-size:11px;font-weight:700;">MV3 READY</span>
    </div>
    <div class="scores">
      <div class="sc" style="background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);color:#fbbf24;">
        <div style="font-size:12px;">S_fetch (Bot)</div>
        <div style="font-size:34px;font-weight:900;">62</div>
      </div>
      <div class="sc" style="background:rgba(14,165,233,0.12);border:1px solid rgba(14,165,233,0.4);color:#38bdf8;">
        <div style="font-size:12px;">S_render (Human)</div>
        <div style="font-size:34px;font-weight:900;">91</div>
      </div>
    </div>
    <div style="padding:12px 14px;border-radius:12px;background:rgba(225,29,72,0.18);border:1px solid rgba(244,63,94,0.45);font-size:13px;font-weight:700;color:#fecdd3;text-align:center;">
      Overlay Active — 2 Ghost Elements Highlighted
    </div>
    <div class="pillar"><span>1. Robots Access</span><strong style="color:#34d399;">100/100</strong></div>
    <div class="pillar"><span>2. Render Parity</span><strong style="color:#fb7185;">45/100</strong></div>
    <div class="pillar"><span>3. Quotability</span><strong style="color:#34d399;">84/100</strong></div>
    <div class="pillar"><span>4. JSON-LD Graph</span><strong style="color:#fbbf24;">70/100</strong></div>
    <div style="margin-top:auto;padding:13px;border-radius:12px;background:linear-gradient(90deg,#059669,#0d9488);text-align:center;font-weight:700;font-size:14px;">Generate Fix Bundle (1-Click Handoff)</div>
  </div>
</body>
</html>`;
}

function screenshotDevToolsDiffHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
  body { margin: 0; width: 1280px; height: 800px; background: #020617; color: #f8fafc; padding: 36px; display: flex; flex-direction: column; gap: 18px; }
  .top { padding: 16px 22px; background: #0f172a; border: 1px solid #1e293b; border-radius: 14px; display: flex; justify-content: space-between; align-items: center; }
  .pills { display: flex; gap: 10px; font-size: 13px; font-weight: 700; }
  .pill { padding: 6px 12px; border-radius: 999px; background: #1e293b; color: #cbd5e1; }
  .pill.red { background: rgba(244,63,94,0.2); border: 1px solid rgba(244,63,94,0.5); color: #fda4af; }
  .btn { padding: 10px 18px; border-radius: 10px; background: #059669; color: #fff; font-weight: 700; font-size: 14px; }
  .split { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .pane { background: #090d1a; border: 1px solid #1e293b; border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; }
  .pane-head { padding: 14px 18px; background: #0f172a; border-bottom: 1px solid #1e293b; font-weight: 700; font-size: 14px; }
  .code { padding: 16px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 1.75; color: #cbd5e1; }
  .hl { background: rgba(244, 63, 94, 0.22); border-left: 3px solid #ef4444; padding: 3px 10px; margin: 4px 0; border-radius: 4px; color: #ffe4e6; display: flex; justify-content: space-between; }
  .tag { background: #dc2626; color: #fff; font-size: 10px; font-weight: 800; padding: 2px 7px; border-radius: 4px; }
  .patch { padding: 16px 20px; background: #052e16; border: 1px solid rgba(16,185,129,0.5); border-radius: 14px; font-family: ui-monospace, monospace; font-size: 13px; color: #bbf7d0; }
</style>
</head>
<body>
  <div class="top">
    <div style="font-weight:800;font-size:18px;">AgentLens DevTools • SSR vs Hydrated DOM Diff Inspector</div>
    <div class="pills">
      <span class="pill red">Suspense Traps (S:/B:): 2</span>
      <span class="pill">Missing Prices: 1</span>
      <span class="pill">JSON-LD Gap: 1</span>
    </div>
    <div class="btn">Export Next.js SSR Patch</div>
  </div>
  <div class="split">
    <div class="pane">
      <div class="pane-head" style="color:#fbbf24;">Raw Server HTML (AI Bot View: OAI-SearchBot)</div>
      <div class="code">
        <div>1  &lt;html lang="en"&gt;</div>
        <div>2    &lt;body&gt;</div>
        <div>3      &lt;!--$?--&gt;&lt;template id="B:0"&gt;&lt;/template&gt;</div>
        <div class="hl"><span>4  &lt;div hidden id="S:0"&gt;Loading price...&lt;/div&gt;</span><span class="tag">SUSPENSE TRAP</span></div>
        <div class="hl"><span>5  &lt;div hidden id="B:1"&gt;Specs pending&lt;/div&gt;</span><span class="tag">SUSPENSE TRAP</span></div>
        <div>6    &lt;/body&gt;</div>
        <div>7  &lt;/html&gt;</div>
      </div>
    </div>
    <div class="pane">
      <div class="pane-head" style="color:#38bdf8;">Live Hydrated DOM (Human Browser View: Chrome)</div>
      <div class="code">
        <div>1  &lt;html lang="en"&gt;</div>
        <div>2    &lt;body&gt;</div>
        <div class="hl"><span>3  &lt;h1&gt;Garuda Velocity X9 Pro&lt;/h1&gt;</span><span class="tag">MISSING HEADING</span></div>
        <div class="hl"><span>4  &lt;p data-price&gt;$199.00 USD — In Stock&lt;/p&gt;</span><span class="tag">MISSING PRICE</span></div>
        <div class="hl"><span>5  &lt;script type="application/ld+json"&gt;{...}&lt;/script&gt;</span><span class="tag">JSON-LD GAP</span></div>
        <div>6    &lt;/body&gt;</div>
        <div>7  &lt;/html&gt;</div>
      </div>
    </div>
  </div>
  <div class="patch">
    <strong>1-Click Exported Patch (AgentSsrPatch.tsx):</strong> export async function AgentSsrFacts() { return &lt;section data-agent-section="verified-ssr-facts"&gt;...&lt;/section&gt;; }
  </div>
</body>
</html>`;
}

async function launchAnyBrowser() {
  const candidates = [
    { headless: true, channel: 'chrome' },
    { headless: true, channel: 'msedge' },
    { headless: true },
  ];
  let lastErr;
  for (const opts of candidates) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('No Chromium, Chrome, or Edge browser found.');
}

async function run() {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  const browser = await launchAnyBrowser();
  try {
    const specs = [
      { file: 'promo-marquee-1280x800.png', width: 1280, height: 800, html: marqueeBannerHtml() },
      { file: 'promo-small-440x280.png', width: 440, height: 280, html: smallPromoTileHtml() },
      { file: 'screenshot-1-dual-score-1280x800.png', width: 1280, height: 800, html: screenshotPopupHtml() },
      { file: 'screenshot-2-devtools-diff-1280x800.png', width: 1280, height: 800, html: screenshotDevToolsDiffHtml() },
    ];

    for (const s of specs) {
      const page = await browser.newPage({ viewport: { width: s.width, height: s.height } });
      await page.setContent(s.html, { waitUntil: 'load' });
      const outPath = path.join(STORE_DIR, s.file);
      await page.screenshot({ path: outPath, type: 'png' });
      await page.close();
      console.log(`Generated ${s.file} (${s.width}x${s.height}): ${fs.statSync(outPath).size} bytes`);
    }
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
