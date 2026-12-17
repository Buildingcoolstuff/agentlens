# Chrome Web Store Listing Metadata — AgentLens

## Store Title (49 / 75 chars)
AgentLens — Open-Source GEO & Agentic Web Auditor

## Short Description / Summary (95 / 132 chars)
Dual-Score Engine, Visual Hydration Blindspot Overlay, and 1-Click Fix Bundle Handoff Exporter.

## Category & Language
- **Category:** Developer Tools / SEO & Web Performance
- **Language:** English

## Detailed Description
Make your website crystal clear to AI search engines (ChatGPT Search / `OAI-SearchBot`, Perplexity / `PerplexityBot`, Claude / `Claude-SearchBot`, and Google AI Overviews) in 1 click — 100% locally in Chrome with zero paid API keys or external LLM calls.

### Core Capabilities
- **Dual-Score Engine ($S_{\text{fetch}}$ vs $S_{\text{render}}$):** Compares raw non-rendering server HTML (what AI bots see) directly against your live hydrated Chrome DOM to quantify your **Crawler Blindness Gap ($\Delta S$)**.
- **DevTools Dual-DOM Diff Inspector (`panel.html`):** Open Chrome DevTools -> **AgentLens** for a side-by-side split view comparing Raw Server HTML and Live Hydrated DOM, highlighting Next.js streaming Suspense traps (`id="S:..."` and `id="B:..."`), missing prices, missing headings, and omitted JSON-LD blocks in neon red.
- **1-Click "Export Patch":** Automatically generates drop-in Next.js Server Component (`AgentSsrPatch.tsx`) fixes that hoist trapped facts into initial SSR HTML.
- **Visual Ghost Element Overlay:** Highlights hydration-only page elements directly on the active tab with pulsing neon red outlines and diagnostic badges.
- **1-Click Fix Bundle Exporter:** Auto-detects Next.js, Shopify, WordPress, Astro, and Static HTML pages and exports synchronized `facts.config.json`, JSON-LD `@graph`, and component snippets.

## Single Purpose & Permissions Justification
- **`activeTab` & `<all_urls>` host permission:** Used solely on user invocation to read the active page's live DOM (`document.documentElement.outerHTML`) and fetch its unrendered server HTML (`credentials: 'omit'`) and `/robots.txt` for client-side comparison.
- **`scripting`:** Used exclusively to inject the AgentLens inspector content script on tabs that were already open before the extension was installed or reloaded.
- **`storage`:** Stores lightweight local extension UI preferences.
- **Privacy Guarantee:** AgentLens never tracks browsing history, sends page contents to third-party servers, sets analytics cookies, or sells user data.
