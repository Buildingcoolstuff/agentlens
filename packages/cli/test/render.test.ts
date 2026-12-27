import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import {
  createRenderNetworkGuard,
  renderHydratedDom,
  resolveChromiumLaunchArgs,
} from '../src/render.js';
import { auditCommand } from '../src/commands/audit.js';

const NODE_MAJOR = Number(process.versions.node.split('.')[0] || 0);

describe('agentlens CLI — Headless Browser Dual-DOM Mode (render.ts, Issue #35)', () => {
  it(
    'renders a local HTML file and evaluates client-side DOM mutations (or degrades cleanly on Node < 20)',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-render-test-'));
      const htmlFile = path.join(tmpDir, 'page.html');

      const htmlContent = `<!DOCTYPE html>
<html>
  <head><title>Hydration Parity Test</title></head>
  <body>
    <main>
      <h1>Product Catalog</h1>
      <div id="ssr-summary">Direct SSR definition of the product catalog.</div>
      <div id="container"></div>
    </main>
    <script>
      const p = document.createElement('div');
      p.id = 'ghost-price';
      p.className = 'price-tag';
      p.textContent = '$499.00 USD';
      document.getElementById('container').appendChild(p);
    </script>
  </body>
</html>`;

      fs.writeFileSync(htmlFile, htmlContent, 'utf8');

      try {
        const fileUrl = pathToFileURL(htmlFile).href;
        const result = await renderHydratedDom(fileUrl, { timeoutMs: 25000, settleDelayMs: 200 });

        if (NODE_MAJOR < 20) {
          expect(result.success).toBe(false);
          expect(result.error).toContain('Node.js >= 20');
          return;
        }

        expect(result.success).toBe(true);
        expect(result.durationMs).toBeGreaterThan(0);
        expect(['chrome', 'msedge', 'chromium']).toContain(result.renderedVia);
        expect(result.html).toContain('id="ghost-price"');
        expect(result.html).toContain('$499.00 USD');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000
  );

  it('gracefully handles missing browser or invalid executable path', async () => {
    const result = await renderHydratedDom('https://example.com', {
      executablePath: '/non/existent/path/to/browser/binary',
    });

    expect(result.success).toBe(false);
    expect(result.html).toBe('');
    expect(result.renderedVia).toBe('none');
    expect(result.error).toBeDefined();
  });

  it(
    'executes auditCommand with --render flag without throwing',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-audit-render-'));
      const htmlFile = path.join(tmpDir, 'index.html');

      const samplePage = `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Acme Cloud Services</title>
  </head>
  <body>
    <main>
      <h1>Acme Cloud Services</h1>
      <p>Acme Cloud Services is an enterprise cloud computing and automated infrastructure management platform that delivers 99.99% uptime, unified database replication, and zero-trust authentication across thirty global availability regions.</p>
      <div id="client-target"></div>
    </main>
    <script>
      const el = document.createElement('span');
      el.id = 'live-pricing';
      el.textContent = '$129.00 / month';
      document.getElementById('client-target').appendChild(el);
    </script>
  </body>
</html>`;

      fs.writeFileSync(htmlFile, samplePage, 'utf8');
      const prevCwd = process.cwd();
      process.chdir(tmpDir);

      try {
        // Should complete cleanly even if falling back on Node < 20
        await expect(
          auditCommand(htmlFile, {
            render: true,
            threshold: '0',
            badge: true,
          })
        ).resolves.not.toThrow();

        // Dynamic badge file should be generated
        expect(fs.existsSync(path.join(tmpDir, 'agentlens-badge.svg'))).toBe(true);
      } finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000
  );

  it('keeps Chromium sandbox enabled under CI=true unless explicitly opted in', () => {
    const prevCi = process.env.CI;
    const prevNoSandbox = process.env.AGENTLENS_CHROMIUM_NO_SANDBOX;

    try {
      process.env.CI = 'true';
      delete process.env.AGENTLENS_CHROMIUM_NO_SANDBOX;

      const defaultCiArgs = resolveChromiumLaunchArgs();
      expect(defaultCiArgs).not.toContain('--no-sandbox');
      expect(defaultCiArgs).not.toContain('--disable-setuid-sandbox');

      const explicitOptArgs = resolveChromiumLaunchArgs({ noSandbox: true });
      expect(explicitOptArgs).toContain('--no-sandbox');
      expect(explicitOptArgs).toContain('--disable-setuid-sandbox');

      process.env.AGENTLENS_CHROMIUM_NO_SANDBOX = '1';
      const envOptArgs = resolveChromiumLaunchArgs();
      expect(envOptArgs).toContain('--no-sandbox');
      expect(envOptArgs).toContain('--disable-setuid-sandbox');
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevNoSandbox === undefined) delete process.env.AGENTLENS_CHROMIUM_NO_SANDBOX;
      else process.env.AGENTLENS_CHROMIUM_NO_SANDBOX = prevNoSandbox;
    }
  });

  it('pins local render network guard strictly to exact target origin and validates external DNS', async () => {
    const localGuard = createRenderNetworkGuard('http://127.0.0.1:4100/app', {
      lookupFn: async (hostname) =>
        hostname === 'rebind.example'
          ? [{ address: '127.0.0.1', family: 4 }]
          : [{ address: '93.184.216.34', family: 4 }],
    });

    await expect(localGuard('http://127.0.0.1:4100/main.js')).resolves.toBe(true);
    await expect(localGuard('http://127.0.0.1:6379/keys')).resolves.toBe(false);
    await expect(localGuard('https://127.0.0.1:4100/main.js')).resolves.toBe(false);
    await expect(localGuard('http://localhost:4100/main.js')).resolves.toBe(false);
    await expect(localGuard('http://[::1]:4100/main.js')).resolves.toBe(false);
    await expect(localGuard('http://169.254.169.254/latest/meta-data/')).resolves.toBe(false);
    await expect(localGuard('https://rebind.example/script.js')).resolves.toBe(false);
    await expect(localGuard('https://cdn.example.com/lib.js')).resolves.toBe(true);

    const fileGuard = createRenderNetworkGuard('file:///tmp/site/index.html', {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    await expect(fileGuard('file:///tmp/site/index.html')).resolves.toBe(true);
    await expect(fileGuard('file:///etc/passwd')).resolves.toBe(false);
    await expect(fileGuard('http://127.0.0.1:6379/')).resolves.toBe(false);
    await expect(fileGuard('data:text/plain,ok')).resolves.toBe(true);
  });

  it(
    'blocks cross-port localhost subresource requests during live headless render',
    async () => {
      if (NODE_MAJOR < 20) return;

      let secretServerHits = 0;
      const secretServer = http.createServer((_req, res) => {
        secretServerHits += 1;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify({ secret: 'leaked' }));
      });

      const targetServer = http.createServer((req, res) => {
        if (req.url === '/same-origin.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'same-origin-ok' }));
          return;
        }
        const secretAddr = secretServer.address();
        const secretPort = typeof secretAddr === 'object' && secretAddr ? secretAddr.port : 0;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html>
<html>
  <body>
    <main>
      <div id="same-origin">pending</div>
      <div id="cross-port">pending</div>
    </main>
    <script>
      (async () => {
        try {
          const sameRes = await fetch('/same-origin.json');
          const sameJson = await sameRes.json();
          document.getElementById('same-origin').textContent = sameJson.status;
        } catch {
          document.getElementById('same-origin').textContent = 'same-failed';
        }
        try {
          await fetch('http://127.0.0.1:${secretPort}/secret');
          document.getElementById('cross-port').textContent = 'leaked';
        } catch {
          document.getElementById('cross-port').textContent = 'blocked';
        }
      })();
    </script>
  </body>
</html>`);
      });

      await new Promise<void>((resolve) => secretServer.listen(0, '127.0.0.1', () => resolve()));
      await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));

      try {
        const targetAddr = targetServer.address();
        const targetPort = typeof targetAddr === 'object' && targetAddr ? targetAddr.port : 0;
        const result = await renderHydratedDom(`http://127.0.0.1:${targetPort}/`, {
          timeoutMs: 25000,
          settleDelayMs: 400,
        });

        expect(result.success).toBe(true);
        expect(result.html).toContain('same-origin-ok');
        expect(result.html).toContain('>blocked<');
        expect(secretServerHits).toBe(0);
      } finally {
        await new Promise<void>((resolve) => targetServer.close(() => resolve()));
        await new Promise<void>((resolve) => secretServer.close(() => resolve()));
      }
    },
    30000
  );
});
