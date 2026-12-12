import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAuditApiRequest } from './functions/api/audit.js';
import { handleBadgeApiRequest } from './functions/api/badge.js';
import { handleOgApiRequest } from './functions/api/og.js';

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
            pathname === '/score';

          if (!isApiRoute) {
            return next();
          }

          try {
            const fullUrl = `http://${req.headers.host || 'localhost'}${reqUrl}`;
            let webReq: Request;

            if (req.method === 'POST') {
              const chunks: Buffer[] = [];
              for await (const chunk of req) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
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
