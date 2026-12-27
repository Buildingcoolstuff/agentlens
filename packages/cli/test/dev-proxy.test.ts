import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { startDevProxyServer } from '../src/commands/dev.js';

function listenEphemeral(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected numeric ephemeral server port.'));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function sendRawHttpRequest(port: number, rawRequestLine: string): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
      socket.write(`${rawRequestLine}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    socket.on('data', (d) => chunks.push(d));
    socket.once('error', reject);
    socket.once('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const headerEnd = raw.indexOf('\r\n\r\n');
      const statusLine = raw.slice(0, raw.indexOf('\r\n'));
      const statusMatch = /^HTTP\/\d\.\d\s+(\d+)/.exec(statusLine);
      resolve({
        statusCode: statusMatch ? Number(statusMatch[1]) : 0,
        body: headerEnd !== -1 ? raw.slice(headerEnd + 4) : raw,
      });
    });
  });
}

async function allocateUnusedPort(): Promise<number> {
  const probe = http.createServer();
  const port = await listenEphemeral(probe);
  await closeServer(probe);
  return port;
}

describe('@agentlens/cli — Dev Proxy Security & Streaming Hardening (Issue #60)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('rejects invalid --proxy URLs with bad scheme or embedded credentials', async () => {
    await expect(
      startDevProxyServer({ proxy: 'ftp://localhost:3000', port: 0, watch: false, quiet: true })
    ).rejects.toThrow(/Only http:\/\/ and https:\/\/ URLs are supported/i);

    await expect(
      startDevProxyServer({
        proxy: 'http://user:secret@127.0.0.1:3000',
        port: 0,
        watch: false,
        quiet: true,
      })
    ).rejects.toThrow(/Embedded URL credentials/i);

    await expect(
      startDevProxyServer({ proxy: 'not a valid url', port: 0, watch: false, quiet: true })
    ).rejects.toThrow(/Invalid --proxy URL/i);
  });

  it('blocks SSRF off-origin request targets (//evil, http://evil, /\\evil) with 400 and 0 upstream leaks', async () => {
    let upstreamHits = 0;
    const upstream = http.createServer((req, res) => {
      upstreamHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ok:${req.url}`);
    });
    const upstreamPort = await listenEphemeral(upstream);
    cleanups.push(() => closeServer(upstream));

    const proxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      watch: false,
      quiet: true,
    });
    cleanups.push(() => proxy.close());

    for (const badLine of [
      'GET //evil.example/p HTTP/1.1',
      'GET http://evil.example/p HTTP/1.1',
      'GET /\\evil.example/p HTTP/1.1',
      'OPTIONS * HTTP/1.1',
    ]) {
      const res = await sendRawHttpRequest(proxy.port, badLine);
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('Bad Request');
    }

    expect(upstreamHits).toBe(0);

    // Server remains healthy for subsequent legitimate requests
    const okRes = await fetch(`${proxy.proxyUrl}/health`);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe('ok:/health');
    expect(upstreamHits).toBe(1);
  });

  it('detects self-proxy loops at startup and rejects recursive requests with 508 Loop Detected', async () => {
    const selfPort = await allocateUnusedPort();
    await expect(
      startDevProxyServer({
        proxy: `http://127.0.0.1:${selfPort}`,
        port: selfPort,
        watch: false,
        quiet: true,
      })
    ).rejects.toThrow(/Self-proxy loop detected/i);

    let forwarded = 0;
    const upstream = http.createServer((req, res) => {
      forwarded += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: req.headers['x-agentlens-proxy-id'],
          hops: req.headers['x-agentlens-proxy-hops'],
        })
      );
    });
    const upstreamPort = await listenEphemeral(upstream);
    cleanups.push(() => closeServer(upstream));

    const proxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      watch: false,
      quiet: true,
    });
    cleanups.push(() => proxy.close());

    // Normal request attaches instance ID and hops=1
    const first = await fetch(`${proxy.proxyUrl}/ok`);
    expect(first.status).toBe(200);
    const meta = (await first.json()) as { id: string; hops: string };
    expect(meta.id).toBe(proxy.proxyId);
    expect(meta.hops).toBe('1');

    // Request echoing same instance ID returns 508 without reaching upstream
    const sameIdLoop = await fetch(`${proxy.proxyUrl}/ok`, {
      headers: { 'x-agentlens-proxy-id': proxy.proxyId },
    });
    expect(sameIdLoop.status).toBe(508);

    // Request exceeding max hops (>= 2) returns 508 without reaching upstream
    const hopLimitLoop = await fetch(`${proxy.proxyUrl}/ok`, {
      headers: { 'x-agentlens-proxy-hops': '2' },
    });
    expect(hopLimitLoop.status).toBe(508);

    expect(forwarded).toBe(1);
  });

  it('preserves multi-value Set-Cookie headers, rewrites same-origin redirects, and keeps external redirects untouched', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === '/robots.txt') {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.url === '/login') {
        res.writeHead(302, {
          'Set-Cookie': ['session=abc123; Path=/; HttpOnly', 'theme=dark; Path=/'],
          Location: `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}/after-login?x=1`,
        });
        res.end();
        return;
      }
      if (req.url === '/oauth') {
        res.writeHead(307, {
          Location: 'https://external.example/oauth?client=123',
        });
        res.end();
        return;
      }
      if (req.url === '/gzip-html') {
        const html = '<!doctype html><html><body><main><h1>Compressed Title</h1><p>Price $99</p></main></body></html>';
        const gz = zlib.gzipSync(Buffer.from(html, 'utf8'));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gz.byteLength),
        });
        res.end(gz);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    const upstreamPort = await listenEphemeral(upstream);
    cleanups.push(() => closeServer(upstream));

    const proxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      watch: false,
      quiet: true,
    });
    cleanups.push(() => proxy.close());

    const loginRes = await fetch(`${proxy.proxyUrl}/login`, { redirect: 'manual' });
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get('location')).toBe(`${proxy.proxyUrl}/after-login?x=1`);
    const setCookies = (loginRes.headers as Headers & { getSetCookie: () => string[] }).getSetCookie();
    expect(setCookies).toEqual(['session=abc123; Path=/; HttpOnly', 'theme=dark; Path=/']);

    const oauthRes = await fetch(`${proxy.proxyUrl}/oauth`, { redirect: 'manual' });
    expect(oauthRes.status).toBe(307);
    expect(oauthRes.headers.get('location')).toBe('https://external.example/oauth?client=123');

    // Decoded gzip HTML response strips stale content-encoding and recalculates content-length
    const gzRes = await fetch(`${proxy.proxyUrl}/gzip-html`);
    expect(gzRes.status).toBe(200);
    expect(gzRes.headers.get('content-encoding')).toBeNull();
    expect(gzRes.headers.get('x-agentlens-s-fetch')).toBeTruthy();
    const gzText = await gzRes.text();
    expect(gzText).toContain('Compressed Title');
  });

  it('streams SSE events without buffering, keeps open past header timeout, and tears down upstream on client abort', async () => {
    let upstreamClosed = false;
    let resolveUpstreamClosed: () => void = () => {};
    const upstreamClosedPromise = new Promise<void>((r) => {
      resolveUpstreamClosed = r;
    });

    const upstream = http.createServer((req, res) => {
      if (req.url === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.flushHeaders?.();
        res.write('data: hello-sse-1\n\n');

        req.on('close', () => {
          upstreamClosed = true;
          resolveUpstreamClosed();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const upstreamPort = await listenEphemeral(upstream);
    cleanups.push(() => closeServer(upstream));

    const proxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      watch: false,
      timeoutMs: 120,
      quiet: true,
    });
    cleanups.push(() => proxy.close());

    await new Promise<void>((resolve, reject) => {
      const clientReq = http.get(`${proxy.proxyUrl}/events`, (clientRes) => {
        expect(clientRes.statusCode).toBe(200);
        let received = '';
        clientRes.on('data', async (chunk: Buffer) => {
          received += chunk.toString('utf8');
          if (received.includes('data: hello-sse-1')) {
            // Confirm SSE stays open longer than timeoutMs (120ms) without being killed
            await new Promise((r) => setTimeout(r, 180));
            expect(upstreamClosed).toBe(false);

            // Now abort client connection and verify upstream tears down cleanly
            clientReq.destroy();
            await Promise.race([
              upstreamClosedPromise,
              new Promise((_, rej) =>
                setTimeout(() => rej(new Error('Upstream SSE connection did not close after client abort')), 2000)
              ),
            ]);
            expect(upstreamClosed).toBe(true);
            resolve();
          }
        });
      });
      clientReq.on('error', (err) => {
        // Ignore expected socket hang up triggered when we intentionally call clientReq.destroy()
        if (!upstreamClosed) {
          reject(err);
        }
      });
    });
  });

  it('returns 504 Gateway Timeout on hanging upstream headers and 502 Bad Gateway when upstream is unreachable', async () => {
    const socketsToDestroy: net.Socket[] = [];
    const stalledServer = http.createServer((req, _res) => {
      socketsToDestroy.push(req.socket);
      // Intentionally never send response headers
    });
    const stalledPort = await listenEphemeral(stalledServer);
    cleanups.push(async () => {
      for (const s of socketsToDestroy) s.destroy();
      await closeServer(stalledServer);
    });

    const slowProxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${stalledPort}`,
      port: 0,
      watch: false,
      timeoutMs: 80,
      quiet: true,
    });
    cleanups.push(() => slowProxy.close());

    const timeoutRes = await fetch(`${slowProxy.proxyUrl}/slow`);
    expect(timeoutRes.status).toBe(504);
    const timeoutJson = (await timeoutRes.json()) as { error: string };
    expect(timeoutJson.error).toContain('timed out');

    const closedPort = await allocateUnusedPort();
    const deadProxy = await startDevProxyServer({
      proxy: `http://127.0.0.1:${closedPort}`,
      port: 0,
      watch: false,
      timeoutMs: 500,
      quiet: true,
    });
    cleanups.push(() => deadProxy.close());

    const badGwRes = await fetch(`${deadProxy.proxyUrl}/down`);
    expect(badGwRes.status).toBe(502);
    const badGwJson = (await badGwRes.json()) as { error: string };
    expect(badGwJson.error).toContain('could not reach upstream');
  });
});
