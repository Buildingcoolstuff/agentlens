import http from 'node:http';
import zlib from 'node:zlib';
import { describe, it, expect } from 'vitest';
import { readResponseBytesWithLimit, readResponseTextWithLimit } from '../src/security.js';
import {
  createPinnedFetch,
  resolveAndValidateHostnameIps,
  safeNodeFetchWithGuards,
} from '../src/node-security.js';

function startLocalServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected numeric ephemeral server port.'));
        return;
      }
      resolve({
        server,
        port: addr.port,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

describe('@agentlens/core/build — Node DNS Pinning & Socket Timeout Guards', () => {
  it('blocks DNS resolutions containing loopback, IPv6 loopback, empty results, or mixed public+private IPs', async () => {
    await expect(
      resolveAndValidateHostnameIps('rebind.nip.io', {
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
      })
    ).rejects.toThrow(/blocked private or reserved IP/i);

    await expect(
      resolveAndValidateHostnameIps('v6rebind.example', {
        lookupFn: async () => [{ address: '::1', family: 6 }],
      })
    ).rejects.toThrow(/blocked private or reserved IP/i);

    await expect(
      resolveAndValidateHostnameIps('mixed.example', {
        lookupFn: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.42', family: 4 },
        ],
      })
    ).rejects.toThrow(/blocked private or reserved IP/i);

    await expect(
      resolveAndValidateHostnameIps('empty.example', {
        lookupFn: async () => [],
      })
    ).rejects.toThrow(/no addresses/i);

    const resolved = await resolveAndValidateHostnameIps('public.example', {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(resolved).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('pins verified IP at connect time, preserves Host header, enforces redirects and byte caps against a real server', async () => {
    let seenHostHeader = '';
    let requestCount = 0;

    const srv = await startLocalServer((req, res) => {
      requestCount += 1;
      seenHostHeader = req.headers.host ?? '';

      if (req.url === '/redirect-ok') {
        res.writeHead(302, { Location: '/final' });
        res.end('redirecting');
        return;
      }
      if (req.url === '/final') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('pinned-ok');
        return;
      }
      if (req.url === '/huge') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('x'.repeat(2048));
        return;
      }
      if (req.url === '/gzip') {
        const gz = zlib.gzipSync(Buffer.from('compressed-pinned-ok', 'utf8'));
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Encoding': 'gzip',
        });
        res.end(gz);
        return;
      }
      if (req.url === '/slow') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('head-chunk');
        // Keep response open without ending until destroyed by timeout abort
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    try {
      // With allowPrivate=false, DNS rebinding resolution to 127.0.0.1 is blocked before connect
      await expect(
        safeNodeFetchWithGuards(`http://rebind.example:${srv.port}/final`, {
          allowAnyPort: true,
          lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
        })
      ).rejects.toThrow(/blocked private or reserved IP/i);
      expect(requestCount).toBe(0);

      // Connect-time IP pinning with allowPrivate=true routes synthetic hostname to loopback + preserves Host
      const lookupToLoopback = async () => [{ address: '127.0.0.1', family: 4 }];
      const { response, finalUrl } = await safeNodeFetchWithGuards(
        `http://pinned.internal.test:${srv.port}/redirect-ok`,
        {
          allowPrivate: true,
          allowAnyPort: true,
          lookupFn: lookupToLoopback,
        }
      );
      expect(finalUrl).toBe(`http://pinned.internal.test:${srv.port}/final`);
      expect(seenHostHeader).toBe(`pinned.internal.test:${srv.port}`);
      expect(await readResponseTextWithLimit(response, 1024)).toBe('pinned-ok');

      // Byte cap enforcement over real chunked HTTP response
      const hugeRes = await safeNodeFetchWithGuards(
        `http://pinned.internal.test:${srv.port}/huge`,
        {
          allowPrivate: true,
          allowAnyPort: true,
          lookupFn: lookupToLoopback,
        }
      );
      await expect(readResponseBytesWithLimit(hugeRes.response, 256)).rejects.toThrow(
        /exceeds maximum allowed size/i
      );

      // Gzip decompression via createPinnedFetch
      const pinnedFetch = createPinnedFetch({
        allowPrivate: true,
        lookupFn: lookupToLoopback,
      });
      const gzRes = await pinnedFetch(`http://pinned.internal.test:${srv.port}/gzip`);
      expect(await readResponseTextWithLimit(gzRes, 1024)).toBe('compressed-pinned-ok');

      // End-to-end socket timeout aborts slow streaming body cleanly
      const slowFetch = await safeNodeFetchWithGuards(
        `http://pinned.internal.test:${srv.port}/slow`,
        {
          allowPrivate: true,
          allowAnyPort: true,
          timeoutMs: 80,
          lookupFn: lookupToLoopback,
        }
      );
      await expect(readResponseTextWithLimit(slowFetch.response, 4096)).rejects.toThrow();
    } finally {
      await srv.close();
    }
  });

  it('aborts gzip/brotli decompression bombs immediately when decompressed bytes exceed maxBytes', async () => {
    const bombRaw = Buffer.alloc(128 * 1024, 0x41); // 128 KB repetitive payload
    const gzipBomb = zlib.gzipSync(bombRaw);
    const brotliBomb = zlib.brotliCompressSync(bombRaw);
    const exactOk = zlib.gzipSync(Buffer.alloc(256, 0x42));
    expect(gzipBomb.byteLength).toBeLessThan(1024);
    expect(brotliBomb.byteLength).toBeLessThan(1024);

    const srv = await startLocalServer((req, res) => {
      if (req.url === '/gzip-bomb') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gzipBomb.byteLength),
        });
        res.end(gzipBomb);
        return;
      }
      if (req.url === '/brotli-bomb') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Encoding': 'br',
          'Content-Length': String(brotliBomb.byteLength),
        });
        res.end(brotliBomb);
        return;
      }
      if (req.url === '/exact-ok') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Encoding': 'gzip',
          'Content-Length': String(exactOk.byteLength),
        });
        res.end(exactOk);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const lookupToLoopback = async () => [{ address: '127.0.0.1', family: 4 }];
    try {
      const pinnedLimited = createPinnedFetch({
        allowPrivate: true,
        lookupFn: lookupToLoopback,
        maxBytes: 1024,
      });

      const gzBombRes = await pinnedLimited(`http://pinned.internal.test:${srv.port}/gzip-bomb`);
      await expect(gzBombRes.text()).rejects.toThrow(/exceeds maximum allowed size/i);

      const brBombRes = await pinnedLimited(`http://pinned.internal.test:${srv.port}/brotli-bomb`);
      await expect(brBombRes.text()).rejects.toThrow(/exceeds maximum allowed size/i);

      const okRes = await safeNodeFetchWithGuards(`http://pinned.internal.test:${srv.port}/exact-ok`, {
        allowPrivate: true,
        allowAnyPort: true,
        lookupFn: lookupToLoopback,
        maxBytes: 256,
      });
      expect((await readResponseTextWithLimit(okRes.response, 256)).length).toBe(256);
    } finally {
      await srv.close();
    }
  });

  it('re-validates DNS resolution on redirect hops and blocks public->private DNS bounce', async () => {
    const hopFetch: typeof fetch = async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.startsWith('https://public-start.example/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://rebinding-hop.example/admin' },
        });
      }
      throw new Error(`Unexpected second hop fetch: ${u}`);
    };

    await expect(
      safeNodeFetchWithGuards('https://public-start.example/go', {
        fetchFn: hopFetch,
        lookupFn: async (hostname) => {
          if (hostname === 'public-start.example') {
            return [{ address: '93.184.216.34', family: 4 }];
          }
          return [{ address: '169.254.169.254', family: 4 }];
        },
      })
    ).rejects.toThrow(/blocked private or reserved IP/i);
  });
});
