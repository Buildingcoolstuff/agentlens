import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportSchemaCommand } from '../src/commands/exportSchema.js';
import { startDevProxyServer, type DevAuditSnapshot } from '../src/commands/dev.js';

describe('@agentlens/cli — export-schema & dev proxy', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('exports JSON Schema Draft 2020-12 and OpenAPI 3.1 to disk and stdout', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-schema-cli-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const outFacts = path.join(tmpDir, 'facts.schema.json');
    const factsResult = await exportSchemaCommand({
      format: 'json-schema',
      target: 'facts',
      out: outFacts,
      stdout: false,
    });

    expect(factsResult.format).toBe('json-schema');
    expect(factsResult.target).toBe('facts');
    expect(fs.existsSync(outFacts)).toBe(true);

    const written = JSON.parse(fs.readFileSync(outFacts, 'utf8')) as Record<string, unknown>;
    expect(written['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(written['$id']).toBe('https://agentlens.dev/schema/facts.config.v1.json');

    const openapiResult = await exportSchemaCommand({
      format: 'openapi',
      stdout: false,
    });
    const openapiDoc = openapiResult.schema as { openapi: string; paths: Record<string, unknown> };
    expect(openapiDoc.openapi).toBe('3.1.0');
    expect(openapiDoc.paths).toHaveProperty('/verify-claim');
  });

  it('rejects unsupported export-schema format or target options', async () => {
    await expect(exportSchemaCommand({ format: 'yaml', stdout: false })).rejects.toThrow(
      /Unsupported --format/
    );
    await expect(exportSchemaCommand({ target: 'unknown', stdout: false })).rejects.toThrow(
      /Unsupported --target/
    );
  });

  it('proxies local HTML, injects diagnostic GEO headers, serves status JSON, and re-audits on file watch', async () => {
    const tmpWatchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-dev-watch-'));
    cleanups.push(() => fs.rmSync(tmpWatchDir, { recursive: true, force: true }));

    let serveRichHtml = false;
    const mockUpstream = http.createServer((req, res) => {
      if (req.url === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('User-agent: *\nAllow: /\n');
        return;
      }
      if (req.url === '/asset.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (serveRichHtml) {
        res.end(
          `<!doctype html><html lang="en"><head><title>Widget Pro</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Widget Pro"}</script></head><body><main><h1>Widget Pro Overview</h1><p>Widget Pro costs $99 per year with 99.9% uptime SLA.</p></main></body></html>`
        );
      } else {
        res.end('<!doctype html><html><body><div id="root"></div></body></html>');
      }
    });

    await new Promise<void>((resolve) => {
      mockUpstream.listen(0, '127.0.0.1', () => resolve());
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          mockUpstream.closeAllConnections?.();
          mockUpstream.close(() => resolve());
        })
    );

    const addr = mockUpstream.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected ephemeral TCP port on mock upstream');
    }
    const upstreamUrl = `http://127.0.0.1:${addr.port}`;

    const observedAudits: DevAuditSnapshot[] = [];
    const proxyHandle = await startDevProxyServer({
      proxy: upstreamUrl,
      port: 0,
      watch: true,
      path: tmpWatchDir,
      debounceMs: 60,
      quiet: true,
      onAudit: (snapshot) => {
        observedAudits.push(snapshot);
      },
    });
    cleanups.push(() => proxyHandle.close());

    // 1. Proxied HTML triggers S_fetch scoring and sets AgentLens headers
    const htmlRes = await fetch(`${proxyHandle.proxyUrl}/`);
    expect(htmlRes.status).toBe(200);
    const initialBody = await htmlRes.text();
    expect(initialBody).toContain('<div id="root">');
    const initialSFetch = Number(htmlRes.headers.get('x-agentlens-s-fetch'));
    expect(Number.isFinite(initialSFetch)).toBe(true);
    expect(htmlRes.headers.get('x-agentlens-status')).toBeTruthy();

    // 2. Non-HTML assets bypass GEO HTML headers
    const jsonRes = await fetch(`${proxyHandle.proxyUrl}/asset.json`);
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('x-agentlens-s-fetch')).toBeNull();
    expect(await jsonRes.json()).toEqual({ ok: true });

    // 3. Control status endpoint returns live telemetry
    const statusRes = await fetch(`${proxyHandle.proxyUrl}/__agentlens/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      status: string;
      auditCount: number;
      lastAudit: DevAuditSnapshot;
    };
    expect(statusJson.status).toBe('ok');
    expect(statusJson.auditCount).toBe(1);
    expect(statusJson.lastAudit.pathname).toBe('/');

    // 4. Switch upstream response to semantic SSR and verify watch / trigger re-audit reflects score lift
    serveRichHtml = true;
    fs.writeFileSync(path.join(tmpWatchDir, 'page.tsx'), 'export const Page = () => null;\n', 'utf8');

    const updatedSnapshot = await proxyHandle.triggerAudit('/', 'watch', 'page.tsx');
    expect(updatedSnapshot).not.toBeNull();
    expect(updatedSnapshot!.sFetch).toBeGreaterThan(initialSFetch);
    expect(observedAudits.length).toBeGreaterThanOrEqual(2);
  });
});
