# `@agentlens/studio` — Interactive Web Studio & Playground

Zero-cost, browser-first Generative Engine Optimization (GEO) playground designed for 1-click deployments on **Cloudflare Pages** or **Vercel**.

## Local Development

```bash
pnpm --filter @agentlens/studio dev
```

Open `http://localhost:5173`. Includes integrated `/api/audit` and `/api/og` dev server endpoints alongside 100% offline in-browser HTML Dual-DOM Sandbox evaluation.

## Free Cloudflare Pages Deployment

```bash
pnpm --filter @agentlens/studio build
npx wrangler pages deploy apps/studio/dist --project-name agentlens-studio
```

The `functions/` directory deploys automatically as Cloudflare Pages Functions:
- `functions/api/audit.ts` — Safe SSR HTML + `robots.txt` fetcher and deterministic 7-pillar scorer
- `functions/api/badge.ts` — Real-time Shields.io-style SVG badge generator and `?format=shields` JSON endpoint (`/api/badge?domain=...`)
- `functions/score.ts` — Clean `/score?url=...` badge endpoint alias (`badge.agentlens.dev/score?url=...`)
- `functions/api/og.ts` — Dynamic 1200×630 OpenGraph SVG scorecard generator
- `functions/audit/[[domain]].ts` — Clean `/audit/<domain>` permalink OpenGraph meta tag injector
