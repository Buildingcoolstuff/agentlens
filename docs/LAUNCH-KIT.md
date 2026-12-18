# AgentLens Day 10 Public Launch Kit

All statistics below come directly from our reproducible live Dual-DOM Chromium benchmark (`node benchmarks/run-geo-benchmark.mjs --render --concurrency 4`) run on `2026-12-18` across **74** live public sites (`74` Dual-DOM rendered, `1` skipped `HTTP 403`). Every score and blindspot is deterministic ($0.00 / zero paid LLM calls).

---

## 1. Hacker News (`Show HN`)

### Title
> **Show HN: AgentLens – Open-source, deterministic GEO & AI search readiness engine**

### Body Copy
Hi HN! I built **AgentLens** ([github.com/Buildingcoolstuff/agentlens](https://github.com/Buildingcoolstuff/agentlens)), an MIT-licensed toolkit that audits what non-rendering AI search crawlers (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`) actually receive before JavaScript runs, compares it against the hydrated browser DOM, and fails CI when critical facts or pricing disappear.

**Why it exists:**
Most AI search crawlers fetch raw HTML without executing React/Next.js bundles or unwrapping streaming `<div hidden id="S:...">` Suspense boundaries. Meanwhile, traditional Lighthouse scores look 95+ green to humans while AI search answers hallucinate or omit pricing completely.

**What we found auditing 74 top developer, AI, SaaS & retail domains live (with headless Chromium Dual-DOM parity):**
- **Median $S_{\text{fetch}}$:** `82/100` (vs Browser $S_{\text{render}}$ `82/100`), with top scorer **Stripe** at `92/100` and **Cal.com / Cloudflare / Mintlify / Netlify** at `89/100`.
- **100% (`74/74`)** lack machine-readable Negative Constraint boundaries (`ncs:v1`) telling AI models what a product *does not* support (the root cause of feature hallucination).
- **85% (`63/74`)** lack Wikidata `sameAs` entity corroboration in JSON-LD.
- **36% (`27/74`)** ship zero Schema.org JSON-LD markup in raw HTML.
- **15% (`11/74`)** leak content inside streaming Suspense boundaries or client-only hydration (`vercel.com` `78 -> 86` $\Delta S=8$, `nextjs.org` `77 -> 87` $\Delta S=10$, `cursor.com` `69 -> 79` $\Delta S=10$, `perplexity.ai` `40 -> 77` $\Delta S=37$, `cohere.com` `40 -> 82` $\Delta S=42$).

**Reproduce any result locally (no API keys required):**
```bash
npx agentlens audit https://stripe.com --render
# Or reproduce the entire GEO benchmark index:
node benchmarks/run-geo-benchmark.mjs --render --concurrency 4
```

What's in the monorepo (`9` packages):
- `agentlens` CLI (`init`, `compile`, `audit --render`, `--sitemap`, SARIF export)
- Official GitHub Action with sticky PR score diffs & blindness gap regression gates
- `@agentlens/next`, `@agentlens/vite`, `@agentlens/runtime/edge` (`/llms.txt` content negotiation + `< 5 KB` WebMCP continuity widget)
- `@agentlens/mcp` stdio server for Cursor / Windsurf / Claude Code
- Web Studio + `/leaderboard` GEO 1000 index (`apps/studio`) & Chrome MV3 Extension (`apps/extension`)

Would love feedback on the 7 deterministic scoring pillars, false-positive edge cases you spot, and domains we should add to `benchmarks/domains.json`!

---

## 2. X / Twitter Launch Thread

**Tweet 1/6 (Hook + Benchmark Data):**
We ran a headless Chromium Dual-DOM GEO audit across 74 top SaaS, AI, and developer domains to see what AI search crawlers (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`) actually read vs. what humans see in Chrome.

Here's what broke (0 LLMs used, 100% deterministic): 🧵👇

**Tweet 2/6 (Client Hydration Blindness):**
AI search crawlers don't wait for React hydration.

Several AI & dev sites lost 8–42 points between hydrated browser DOM (`S_render`) and raw SSR HTML (`S_fetch`):
- `cohere.com`: 40 → 82 (ΔS = 42 pts)
- `perplexity.ai`: 40 → 77 (ΔS = 37 pts)
- `nextjs.org`: 77 → 87 (ΔS = 10 pts)
- `cursor.com`: 69 → 79 (ΔS = 10 pts)
- `vercel.com`: 78 → 86 (ΔS = 8 pts)

Meanwhile `stripe.com` led all 74 domains at **92/100** with zero blindness gap.

**Tweet 3/6 (Why Next.js Streaming Suspense Traps Bots):**
If critical pricing or specs live inside a `<Suspense>` boundary, Next.js streams `<div hidden id="S:1">...</div>` + `<template id="B:1">` and swaps it via inline JS.

Non-rendering bots strip `hidden` divs and skip `<script>` tags—leaving prices completely invisible to AI search.

**Tweet 4/6 (Hallucination Root Cause):**
Across all 74 audited sites:
• 100% (`74/74`) lacked machine-readable Negative Constraint boundaries (`does not support offline mode`, `not waterproof`)
• 85% lacked Wikidata `sameAs` entity IDs
• 36% shipped zero JSON-LD in raw HTML
• 15% leaked data via Suspense/hydration gaps

**Tweet 5/6 (Full Stack Workflow):**
So we built **AgentLens** (`MIT`, TypeScript, $0.00 cost):
1. CLI & Playwright Dual-DOM gate (`npx agentlens audit --render`)
2. GitHub Action with PR score diff comments & SARIF alerts
3. `@agentlens/next`, `@agentlens/vite`, `@agentlens/runtime/edge` for `/llms.txt` negotiation
4. Chrome DevTools Extension + Studio Web Leaderboard

**Tweet 6/6 (CTA + Contribute):**
Reproduce the benchmark yourself or add your company's domain to our GEO 1000 Index via PR:
GitHub: https://github.com/Buildingcoolstuff/agentlens
Leaderboard Data: `benchmarks/GEO-LEADERBOARD.md`
Star, fork, or grab a labeled `good first issue`! ⭐

---

## 3. LinkedIn Announcement Post

Headline: **We audited 74 top tech & AI websites with a deterministic Dual-DOM bot simulator—here is why AI Search answers miss pricing and specs.**

Teams spend months chasing Lighthouse 100 scores, yet still see ChatGPT Search, Perplexity, and Claude get their pricing, availability, or product limits wrong.

Over 10 sprints, we built **AgentLens**—an open-source, MIT-licensed Generative Engine Optimization (GEO) toolkit that runs locally in Node, CI, Edge Workers, IDEs (MCP), and Chrome with **$0 in paid LLM calls**.

Key takeaways from auditing **74 live sites** with raw SSR HTTP vs. Chromium headless rendering:
1. **Ecosystem Median `S_fetch` is 82/100** (led by Stripe at 92/100, Cal.com/Cloudflare/Mintlify/Netlify at 89/100).
2. **15% of audited sites leak content behind hydration/Suspense boundaries**, causing gaps up to **42 points** between browser rendering and crawler fetches.
3. **100% lack explicit Negative Constraint declarations (`ncs:v1`)**, leaving retrieval models to guess what your product *cannot* do.
4. **36% emit zero Schema.org JSON-LD** and **85% omit Wikidata authority links**.

Try the CLI in 10 seconds:
`npx agentlens audit https://yoursite.com --render`

Full open-source monorepo, GitHub Action, Studio Leaderboard, and Chrome Extension: https://github.com/Buildingcoolstuff/agentlens

---

## 4. Reddit (`r/nextjs` & `r/webdev`) Technical Post

### Title
> **Why AI search crawlers miss your Next.js Suspense pricing—and how we audited 74 live sites deterministically in CI**

Hey `r/nextjs` / `r/webdev`,

We built **AgentLens** (MIT open source, zero paid LLM keys) after noticing a subtle Next.js App Router gotcha: wrapping pricing cards or product comparison specs inside `<Suspense>` emits `<div hidden id="S:...">` + `<template id="B:...">` in initial SSR output, then reveals them via client-side `$RC(...)` JS execution.

Human browsers see zero issues. Non-rendering AI crawlers (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`) discard `hidden` containers and ignore JS chunks—so your actual price or limits vanish from retrieved context.

**Real telemetry across 74 live sites (audited with Playwright `domcontentloaded` + raw fetch):**
- Top scores (`stripe.com` 92/100, `cloudflare.com`/`mintlify.com`/`netlify.com`/`cal.com` 89/100) keep structured JSON-LD and primary copy synchronously in initial HTML (`Blindness Gap = 0`).
- Streaming/hydration-heavy pages showed 8–42 point gaps between raw SSR and Chromium DOM (`vercel.com` 78→86, `nextjs.org` 77→87, `cursor.com` 69→79, `perplexity.ai` 40→77, `cohere.com` 40→82).

**Fix in App Router / CI:**
1. Hoist critical pricing, availability, and negative product boundaries out of `<Suspense>` into the root Server Component HTML.
2. Add `@agentlens/next` (`withAgentLens`) to validate `facts.config.json`, fail builds on stale negative-constraint dates, and emit `/llms.txt` + `/.well-known/brand-facts.json` automatically.
3. Gate PRs in GitHub Actions with `npx agentlens audit --render --threshold 80` to fail builds when Crawler Blindness Gap (`S_render - S_fetch`) regresses.

Repo & benchmark runner: https://github.com/Buildingcoolstuff/agentlens (reproduce with `node benchmarks/run-geo-benchmark.mjs --render --concurrency 4`). Curious how your Next.js/Vite sites score!

---

## 5. Product Hunt Listing Draft

- **Name:** AgentLens
- **Tagline (58 chars):** Deterministic GEO & AI crawler auditor—Lighthouse for AI
- **Topics:** Developer Tools, Open Source, Artificial Intelligence, SEO
- **First Maker Comment:** Highlight zero paid LLM determinism, 7-pillar scoring (`S_fetch` vs `S_render` Blindness Gap), CLI `--sitemap` crawler, official GitHub Action, Studio Web Leaderboard, and Chrome DevTools Dual-DOM Extension.
