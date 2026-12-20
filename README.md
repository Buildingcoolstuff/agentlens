# AgentLens (`agentlens`)

> **The Open-Source Generative Engine Optimization (GEO) & Agentic Web Engine — Audit in the Browser, Compile in the Build, Orient at the Edge.**

<div align="center">

[![CI](https://github.com/Buildingcoolstuff/agentlens/actions/workflows/ci.yml/badge.svg)](https://github.com/Buildingcoolstuff/agentlens/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Turborepo](https://img.shields.io/badge/monorepo-Turborepo-blue)](https://turbo.build/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6.svg)](https://www.typescriptlang.org/)
[![pnpm](https://img.shields.io/badge/pnpm-12.x-orange.svg)](https://pnpm.io/)
[![Unit Tests](https://img.shields.io/badge/tests-119%20passed-brightgreen.svg)](https://github.com/Buildingcoolstuff/agentlens/actions)
[![MCP Server](https://img.shields.io/badge/MCP-1.6.1-purple.svg)](https://modelcontextprotocol.io)
[![Good First Issues](https://img.shields.io/github/issues/Buildingcoolstuff/agentlens/%F0%9F%8C%B1%20good%20first%20issue?color=7057ff&label=good%20first%20issues)](https://github.com/Buildingcoolstuff/agentlens/issues?q=is%3Aissue+is%3Aopen+label%3A%22%F0%9F%8C%B1+good+first+issue%22)

[Features](#-the-generative-engine-optimization-geo-problem) •
[Architecture](#-monorepo-architecture) •
[7 Deterministic Pillars](#-the-7-deterministic-pillars) •
[Quick Start](#-quick-start) •
[GEO 1000 Leaderboard](#-geo-1000-benchmark-leaderboard) •
[Comparison Matrix](#-why-agentlens-vs-alternatives) •
[MCP Server](#-ide-model-context-protocol-mcp-server) •
[Launch Kit](./docs/LAUNCH-KIT.md) •
[Contributing](#-contributing--community)

</div>

---

## ⚡ The Generative Engine Optimization (GEO) Problem

Modern web applications are built for human rendering engines (V8, WebKit) that execute megabytes of JavaScript, unwrap streaming suspense tags, and fetch pricing via client-side GraphQL.

However, **AI Search Crawlers** (such as `OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`, and `Googlebot` AI Overviews) **do NOT render JavaScript**. They fetch raw HTML. When an AI crawler indexes your site:
1. **Hydration Blindspots**: Dynamic pricing, sizing, stock levels, and specs hidden in client JS or Next.js streaming `<div hidden id="S:...">` tags are completely lost.
2. **Hallucination Cascades**: When retrieval engines find ambiguous or missing boundaries, LLMs invent answers (hallucinating waterproof claims, unverified warranties, or incompatible operating systems).
3. **Fragmented Pronouns**: Content starting with "It features...", "They provide..." gets split into isolated RAG chunks where entity context is severed.

**AgentLens solves this with 100% deterministic, zero-cost, local tooling.**

```text
[ Browser / DevTools ]           [ Build / CI Engine ]            [ Edge & Runtime ]
   Chrome MV3 Extension            npx agentlens audit / compile    @agentlens/runtime
   Pulsing Ghost Overlay  ───────▶ SARIF GitHub Code Scanning ───▶ Zero-CLS Continuity Bar
   1-Click Fix Bundle              Deterministic 7-Pillars          W3C WebMCP Bridge
```

---

## ⚖ Why AgentLens? (vs. Alternatives)

| Feature | Traditional SEO (Lighthouse / Ahrefs) | LLM-as-a-Judge API Tools | **AgentLens** |
|:---|:---:|:---:|:---:|
| **Cost** | Free to \$99+/mo | \$0.03 – \$0.15 per page | **100% Free & Open Source ($0.00)** |
| **Execution Environment** | Local / Cloud | Requires paid OpenAI/Anthropic API | **Runs 100% locally in Browser, Node, CI, Edge** |
| **Deterministic Output** | Mixed | ❌ Non-deterministic (LLM drift) | **✅ 100% Identical outputs for identical inputs** |
| **Next.js Suspense Traps** | ❌ Ignored | ❌ Misses streaming chunks | **✅ Detects `<div hidden id="S:...">` & `<template>`** |
| **Negative Boundaries (NCS)**| ❌ None | ❌ Untracked | **✅ Enforces `ncs:v1` boundaries & review dates** |
| **IDE MCP Integration** | ❌ None | ❌ Rare | **✅ Built-in stdio MCP server for Cursor/Claude** |
| **AI Continuity Bar** | ❌ None | ❌ None | **✅ < 5 KB Zero-CLS floating widget** |
| **WebMCP Browser Tools** | ❌ None | ❌ None | **✅ `navigator.modelContext` bridge** |

---

## 🏗 Monorepo Architecture

AgentLens is built as an MIT-licensed TypeScript monorepo using **Turborepo** and **pnpm workspaces**:

```text
agentlens/
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── packages/
│   ├── schema/        # @agentlens/schema - Zod schemas & types for facts.config.json, NCS v1, and Reports
│   ├── core/          # @agentlens/core - Pure deterministic scoring, DOM diffing, RFC 9309 robots parser, NCS guard
│   ├── runtime/       # @agentlens/runtime - < 5KB Zero-CLS AI Continuity Bar & WebMCP bridge
│   ├── next/          # @agentlens/next - Next.js Webpack & Turbopack build-time plugin
│   ├── vite/          # @agentlens/vite - Vite/Rollup plugin (Astro, Nuxt, SvelteKit, SPAs)
│   ├── cli/           # agentlens - CLI (`npx agentlens init | audit | compile | dev | export-schema | sarif`) + Wikidata resolver
│   └── mcp/           # @agentlens/mcp - Local stdio Model Context Protocol server for Cursor, Windsurf, Claude Code
├── apps/
│   ├── extension/     # Chrome MV3 Extension (Popup + DevTools Panel + Visual Hydration Blindspot Overlay)
│   └── studio/        # Interactive Web Studio & GEO 1000 Leaderboard (`/leaderboard`, Circular Dials, OG Cards)
├── benchmarks/        # GEO 1000 Benchmark Catalog (`domains.json`), Chromium Runner & Ranked Snapshot
├── docs/              # Public Launch Kit (`LAUNCH-KIT.md`) & Community Guides
└── examples/
    └── garuda-storefront/ # Testbed site with intentional CSR traps, streaming fallbacks, and puffery
```

---

## 🔬 The 7 Deterministic Pillars

AgentLens computes two reproducible headline scores:
- **$S_{\text{fetch}}$ (Bot View)**: What non-rendering AI crawlers see (0–100).
- **$S_{\text{render}}$ (Human View)**: What full JS-rendering browsers see (0–100).
- **$\text{Blindness Gap} = S_{\text{render}} - S_{\text{fetch}}$**.

| Pillar | Focus | Key Checks | Weight |
|---|---|---|:---:|
| **1. Robots Access** | RFC 9309 Compliance | Evaluates `OAI-SearchBot`, `PerplexityBot`, `Claude-SearchBot`. User-action fetchers advisory; training crawlers badge-only. | 15% |
| **2. Render Parity** | Dual-DOM Hydration | Next.js streaming suspense traps (`<div hidden id="S:...">`), 3-gram Shingle Jaccard, numeric token recall, Ghost Elements. | 25% |
| **3. Quotability & Noise** | Fact vs. Puffery | First-30% direct answer density, fact verbs vs. marketing puffery buzzwords, bare-pronoun RAG fragmentation. | 15% |
| **4. JSON-LD Graph** | Structured Data Integrity | Duplicate/conflicting `@type: Product` blocks (Shopify trap), `@id` cross-references, visible HTML markup parity. | 15% |
| **5. Entity Freshness** | Authority Corroboration | Wikidata Q-ID verification via `sameAs`, `dateModified` freshness (< 365 days). | 10% |
| **6. Negative Boundaries** | Boundary Protection | Negative Constraint Schema (`ncs:v1`), explicit `value: false` declarations, closed-world sets, `reviewBy` expiry. | 10% |
| **7. Continuity & WebMCP** | Agent Interoperability | Zero-CLS overlay, W3C WebMCP (`navigator.modelContext`) tool auto-registration, `[data-agent-section]` anchors. | 10% |

---

## 🚀 Quick Start

### 1. Initialize Brand Facts
Auto-discover your brand's authoritative Wikidata Q-ID and scaffold `facts.config.json`:
```bash
npx agentlens init https://yourwebsite.com
```

### 2. Compile Synchronized Artifacts
Compile your single source of truth into machine ledgers and synchronized framework components:
```bash
npx agentlens compile
```
Emits:
- `public/.well-known/brand-facts.json` (Canonical machine ledger)
- `public/llms.txt` (With `## Boundaries & Negative Constraints` prioritized first)
- `components/AgentFacts.tsx` (Next.js / React)
- `components/AgentFacts.astro` (Astro)
- `snippets/agentlens-facts.liquid` (Shopify)
- `agentlens-facts.php` (WordPress)

### 2b. Zero-Config Framework Build Plugins (`@agentlens/next` & `@agentlens/vite`)
Validate `facts.config.json`, fail builds on expired Negative Constraints (`reviewBy < now`), check bare-pronoun RAG fragmentation, and compile `llms.txt` + `brand-facts.json` automatically during builds:
```ts
// next.config.ts
import { withAgentLens } from '@agentlens/next';
export default withAgentLens({
  failOnExpiredConstraints: true,
  emitLlmsTxt: true,
  strictPronounChecks: true,
});
```
```ts
// vite.config.ts (Vite, Astro, Nuxt, SvelteKit)
import { defineConfig } from 'vite';
import { agentlens } from '@agentlens/vite';
export default defineConfig({
  plugins: [agentlens({ failOnExpiredConstraints: true, emitLlmsTxt: true })],
});
```

### 3. CI Audit, GitHub Action & SARIF
Add AgentLens directly to GitHub Actions for sticky PR score diffs, step summaries, and Code Scanning annotations:
```yaml
- uses: Buildingcoolstuff/agentlens/.github/actions/agentlens-action@main
  with:
    file: ./dist/index.html # or url: https://staging.example.com
    threshold: '80'
    render: 'true'
    comment-on-pr: 'true'
    upload-sarif: 'true'
```

Or run the CLI directly in any CI pipeline:
```bash
# Audit a live URL with Dual-DOM headless Chromium
npx agentlens audit https://yourwebsite.com --render --threshold 80 --sarif

# Audit a local HTML build artifact with baseline regression check
npx agentlens audit ./dist/index.html --threshold 80 --baseline ./base-report.json --max-gap-increase 10
```
Fails CI (`exit 1`) if $S_{\text{fetch}} < 80$, if any Negative Constraint is expired, if visible parity fails, or if Crawler Blindness Gap increases by more than 10 points. Emits `agentlens.sarif` for GitHub Code Scanning and rich Markdown into `$GITHUB_STEP_SUMMARY`.

### 3b. Batch Sitemap Auditing & Enterprise Reports (`--sitemap`, `--format`, `--output`)
Crawl `sitemap.xml` and `<sitemapindex>` feeds concurrently with per-origin `robots.txt` caching, live progress bars, domain-wide $S_{\text{fetch}}$ medians, worst-5 URL prioritization, and executive agency reports with remediation snippets:
```bash
# Audit up to 50 URLs concurrently from a sitemap with rate limiting
npx agentlens audit --sitemap https://yourwebsite.com/sitemap.xml --limit 50 --concurrency 5

# Export domain JSON, Executive Markdown, and SARIF into ./reports
npx agentlens audit --sitemap https://yourwebsite.com/sitemap.xml --format json,md,sarif --output ./reports
```

### 3c. Live Local Dev Proxy & JSON Schema / OpenAPI Export (`dev`, `export-schema`)
Get instant per-request GEO diagnostics during local development and export Draft 2020-12 / OpenAPI 3.1 contracts (paired with `.vscode/agentlens.code-snippets` and [packages/schema/schemas/facts.config.v1.json](./packages/schema/schemas/facts.config.v1.json)):
```bash
# Proxy local Next.js / Vite dev server and re-audit automatically on file edits
npx agentlens dev --proxy http://localhost:3000 --port 4000 --watch

# Export Draft 2020-12 JSON Schema (ncs or facts) or OpenAPI 3.1 spec
npx agentlens export-schema --format json-schema --target facts --out ./facts.schema.json
npx agentlens export-schema --format openapi --out ./agentlens-ncs-openapi.json
```

### 4. Dynamic Edge Middleware & Telemetry-Free Analytics (`@agentlens/runtime`)
Stream dynamic `/llms.txt`, `/llms-full.txt`, and AI crawler Markdown negotiation at the edge (**Cloudflare Workers**, **Vercel Edge**, **Next.js App Router**), plus track AI search arrivals cleanly without cookies or backend tracking:
```ts
// app/llms.txt/route.ts
import { createLlmsRouteHandler } from '@agentlens/runtime/edge';
import factsConfig from '@/facts.config.json';

export const runtime = 'edge';
export const GET = createLlmsRouteHandler({ config: factsConfig });
```
```ts
// Client-side telemetry-free AI arrival hook (sessionStorage only)
import { initAgentLensRuntime } from '@agentlens/runtime';
initAgentLensRuntime({
  onAiArrival: (event) => console.log('AI Arrival:', event.source, event.targetSection),
});
```
Ready-to-copy templates are included in [examples/edge-templates](./examples/edge-templates).

### 5. Serverless Dynamic SVG Badge API & Shields.io Endpoint (`badge.agentlens.dev`)
Embed live GEO readiness scores in any GitHub `README.md` via `/api/badge?domain=<domain>` or `/score?url=<url>`, with 24-hour edge caching (`max-age=86400`), Shields.io color thresholds (`#10b981` $\ge 80$, `#f59e0b` $60\text{–}79$, `#ef4444` $< 60$), `?style=flat|flat-square|for-the-badge`, and `?format=shields` JSON endpoint support:

```markdown
[![AgentLens GEO Score](https://badge.agentlens.dev/score?url=https://your-site.com)](https://studio.agentlens.dev)
```

Deploy standalone via `createBadgeWorkerHandler()` in `@agentlens/runtime/edge` ([cloudflare-badge-worker.ts](./examples/edge-templates/cloudflare-badge-worker.ts)), or generate snippets interactively with the **Get Badge** modal in `apps/studio`.

---

## 🏆 GEO 1000 Benchmark Leaderboard

AgentLens maintains an open-source, reproducible **GEO 1000 Benchmark Index** ([benchmarks/GEO-LEADERBOARD.md](./benchmarks/GEO-LEADERBOARD.md)) auditing public software, AI, cloud, e-commerce, and open-source domains with raw SSR HTTP vs. headless Chromium Dual-DOM parity:

```bash
# Run the live Dual-DOM benchmark runner across benchmarks/domains.json
pnpm --filter agentlens... build
node benchmarks/run-geo-benchmark.mjs --render --concurrency 4
```

- **Studio Interactive View**: Explore live rankings, filter by failure mode (`Suspense Traps`, `Missing JSON-LD`, `Missing Wikidata`, `Marketing Puffery`), and launch 1-click live audits at `/leaderboard` or query `/api/leaderboard`.
- **Weekly Refresh**: Automated GitHub Workflow ([geo-benchmark.yml](./.github/workflows/geo-benchmark.yml)) re-audits the domain catalog every Monday and uploads JSON + Markdown snapshots.
- **Launch Distribution Kit**: Show HN copy, benchmark data cards, Reddit Next.js deep-dive, and social threads are ready in [docs/LAUNCH-KIT.md](./docs/LAUNCH-KIT.md).
- **Add Your Domain**: Submit a 1-line PR appending your domain to [benchmarks/domains.json](./benchmarks/domains.json) to join the next weekly sweep toward 1,000 indexed sites.

---

## 🔌 IDE Model Context Protocol (MCP) Server

Connect AgentLens directly to **Cursor**, **Windsurf**, or **Claude Code**:

```json
{
  "mcpServers": {
    "agentlens": {
      "command": "npx",
      "args": ["-y", "@agentlens/mcp"]
    }
  }
}
```

### Available MCP Tools & Prompts:
- `audit_url_or_html`: Computes $S_{\text{fetch}}$, $S_{\text{render}}$, and actionable deductions.
- `extract_ghost_csr_elements`: Pinpoints Next.js streaming traps and prices hidden in client JS.
- `compile_brand_facts`: Validates and compiles `facts.config.json`.
- `verify_claim_against_ncs`: Deterministically checks claims (`supported` | `contradicted` | `unknown`) against explicit boundaries.
- `generate_ssr_refactor_plan`: Generates framework-specific SSR hoisting plans (`nextjs`, `vite`, `astro`, `html`) from Dual-DOM HTML diffs.
- **MCP Prompts**: `audit_page_geo` and `fix_ssr_ghost_elements` guide Cursor, Windsurf, and Claude Code through deterministic GEO remediation.

---

## 🧩 Chrome MV3 Extension

Load `apps/extension/dist` as an unpacked extension in Chrome:
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `agentlens/apps/extension/dist`.
3. Open any website:
   - **Dual-Score Header**: Instant readout of $S_{\text{fetch}}$ vs $S_{\text{render}}$ (auto-injecting `content.js` seamlessly onto pre-existing open tabs via `chrome.scripting`).
   - **DevTools SSR vs Hydrated Diff Inspector**: Open Chrome DevTools -> **AgentLens** for a side-by-side HTML split view highlighting Next.js streaming Suspense traps (`id="S:..."`, `id="B:..."`), missing prices, headings, and JSON-LD nodes in neon red, plus a 1-click **Export Patch** Next.js Server Component generator.
   - **Highlight Ghost Elements**: 1-click toggle that outlines elements missing from raw SSR in pulsing neon red with tooltip diagnostics.
   - **1-Click Fix Bundle Handoff**: Extracts missing facts and outputs ready-to-paste `facts.config.json`, JSON-LD, and Next.js / Shopify snippets.

Package & validate for Chrome Web Store release (`dist-package/agentlens-chrome-v1.0.0.zip` + assets in `apps/extension/store-assets/`):
```bash
pnpm --filter @agentlens/extension... build
pnpm --filter @agentlens/extension package
```

---

## 🧪 Testing & Verification

Run the full deterministic test suite across the monorepo:
```bash
pnpm install
pnpm build
pnpm test
pnpm check-types
```

---

## 🤝 Contributing & Community

AgentLens is built by and for the developer community. Whether you are fixing a typo, adding a domain to [benchmarks/domains.json](./benchmarks/domains.json), polishing a CLI help screen, or extending our core deterministic analyzers, every contribution makes the agentic web more reliable.

- 📖 **New here?** Read our [Contributing Guide](./CONTRIBUTING.md) and [Code of Conduct](./CODE_OF_CONDUCT.md).
- 🌱 **Good First Issues (Hacktoberfest Friendly):** Explore approachable starter tasks labeled [`🌱 good first issue`](https://github.com/Buildingcoolstuff/agentlens/issues?q=is%3Aissue+is%3Aopen+label%3A%22%F0%9F%8C%B1+good+first+issue%22) and [`🎯 beginner-friendly`](https://github.com/Buildingcoolstuff/agentlens/issues?q=is%3Aissue+is%3Aopen+label%3A%22%F0%9F%8E%AF+beginner-friendly%22).
- 🚀 **Bounty-Ready Milestones:** Tackle high-impact architecture tracks under [`🚀 bounty-ready`](https://github.com/Buildingcoolstuff/agentlens/issues?q=is%3Aissue+is%3Aopen+label%3A%22%F0%9F%9A%80+bounty-ready%22) and [`🤝 help wanted`](https://github.com/Buildingcoolstuff/agentlens/issues?q=is%3Aissue+is%3Aopen+label%3A%22%F0%9F%A4%9D+help+wanted%22).
- 👥 **Maintainers & Contributors:** Created by [Adnan9-63](https://github.com/Adnan9-63) — view all [GitHub Contributors](https://github.com/Buildingcoolstuff/agentlens/graphs/contributors).

Each issue comes with clear file pointers, reproduction steps, and mentoring tips to get your pull request reviewed and merged fast.

---

## 📄 License

MIT © 2026 AgentLens Maintainers. Free for commercial and open-source use.
