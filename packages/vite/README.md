# `@agentlens/vite`

Official Vite & Rollup build-time plugin for **AgentLens** supporting Vite SPAs, Astro, Nuxt, SvelteKit, and SolidStart.

## Installation

```bash
pnpm add -D @agentlens/vite
```

## Usage (`vite.config.ts`)

```ts
import { defineConfig } from 'vite';
import { agentlens } from '@agentlens/vite';

export default defineConfig({
  plugins: [
    agentlens({
      failOnExpiredConstraints: true,
      emitLlmsTxt: true,
      strictPronounChecks: true,
      auditBuildOutput: true,
      threshold: 80,
    }),
  ],
});
```
