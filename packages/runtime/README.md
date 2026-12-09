# `@agentlens/runtime`

Ultra-lightweight (`≤ 5 KB` gzipped IIFE) Zero-CLS AI Continuity Bar, WebMCP browser bridge (`navigator.modelContext`), telemetry-free referrer analytics hook, and Edge `/llms.txt` content-negotiation runtime.

## 1. Browser Runtime & Telemetry-Free AI Arrival Hook (Issue #9)

```ts
import { initAgentLensRuntime, getSessionArrivals } from '@agentlens/runtime';

initAgentLensRuntime({
  onAiArrival: (event) => {
    // Route into your own Plausible / PostHog / GA4 pipeline
    // event: { source: 'chatgpt.com', layer: 1, targetSection: 'pricing', pathname, timestamp }
    console.log('AI Search Arrival:', event);
  },
});
```

All arrival events are recorded strictly in browser `sessionStorage` (`zero` cookies, `zero` third-party beacons).

## 2. Dynamic `/llms.txt` & Edge Content Negotiation (`@agentlens/runtime/edge`, Issue #39)

### Next.js App Router (`app/llms.txt/route.ts`)

```ts
import { createLlmsRouteHandler } from '@agentlens/runtime/edge';
import factsConfig from '@/facts.config.json';

export const runtime = 'edge';
export const GET = createLlmsRouteHandler({ config: factsConfig });
```

### Cloudflare Workers

```ts
import { createCloudflareWorkerHandler } from '@agentlens/runtime/edge';
import factsConfig from './facts.config.json';

export default createCloudflareWorkerHandler({ config: factsConfig });
```
