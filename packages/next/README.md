# `@agentlens/next`

Official Next.js build-time plugin for **AgentLens**. Validates `facts.config.json`, enforces Negative Constraint Schema (`ncs:v1`) expiry gates, catches RAG bare-pronoun fragments, and compiles `public/llms.txt` + `public/.well-known/brand-facts.json` automatically during Webpack and Turbopack builds.

## Installation

```bash
pnpm add -D @agentlens/next
```

## Usage (`next.config.ts`)

### Standalone Wrapper (Issue #36)

```ts
import { withAgentLens } from '@agentlens/next';

export default withAgentLens({
  failOnExpiredConstraints: true,
  emitLlmsTxt: true,
  strictPronounChecks: true,
});
```

### Wrapping an Existing Next Config

```ts
import type { NextConfig } from 'next';
import { withAgentLens } from '@agentlens/next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default withAgentLens(nextConfig, {
  failOnExpiredConstraints: true,
  emitLlmsTxt: true,
  strictPronounChecks: true,
});
```
