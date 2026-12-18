import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAuditApiRequest } from './functions/api/audit.js';
import { handleBadgeApiRequest } from './functions/api/badge.js';
import { handleLeaderboardApiRequest } from './functions/api/leaderboard.js';
import { handleOgApiRequest } from './functions/api/og.js';

const MAX_DEV_POST_BYTES = 2 * 1024 * 1024;

function studioDevApiPlugin(): Plugin {
  return {
    name: 'agentlens-studio-dev-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(
        async (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
          const reqUrl = req.url || '/';
          const pathname = reqUrl.split('?')[0] || '/';
          const isApiRoute =
            pathname === '/api/audit' ||
            pathname === '/api/og' ||
            pathname === '/api/badge' ||
            pathname === '/api/leaderboard' ||
            pathname === '/score';

          if (!isApiRoute) {
            return next();
          }

          try {
            const fullUrl = new URL(reqUrl, 'http://localhost').toString();
            let webReq: Request;

            if (req.method === 'POST') {
              const chunks: Buffer[] = [];
              let totalBytes = 0;
              for await (const chunk of req) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                totalBytes += buf.byteLength;
                if (totalBytes > MAX_DEV_POST_BYTES) {
                  res.statusCode = 413;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.end(JSON.stringify({ error: 'Request body exceeds 2 MB limit.' }));
                  return;
                }
                chunks.push(buf);
              }
              webReq = new Request(fullUrl, {
                method: 'POST',
                headers: req.headers as Record<string, string>,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            } else {
              webReq = new Request(fullUrl, {
                method: req.method || 'GET',
                headers: req.headers as Record<string, string>,
              });
            }

            let webRes: Response;
            if (pathname === '/api/og') {
              webRes = handleOgApiRequest(webReq);
            } else if (pathname === '/api/badge' || pathname === '/score') {
              webRes = await handleBadgeApiRequest(webReq);
            } else if (pathname === '/api/leaderboard') {
              webRes = handleLeaderboardApiRequest(webReq);
            } else {
              webRes = await handleAuditApiRequest(webReq);
            }

            res.statusCode = webRes.status;
            webRes.headers.forEach((value, key) => {
              res.setHeader(key, value);
            });
            res.end(await webRes.text());
          } catch (err) {
            next(err);
          }
        }
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), studioDevApiPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
