/**
 * Drop-in Next.js App Router Handler (`app/llms-full.txt/route.ts`)
 */
import { createLlmsRouteHandler } from '@agentlens/runtime/edge';
import { FactsConfigSchema } from '@agentlens/schema';
import factsConfig from '../garuda-storefront/facts.config.json';

export const runtime = 'edge';

export const GET = createLlmsRouteHandler({
  config: FactsConfigSchema.parse(factsConfig),
  full: true,
  extraSections: async () =>
    '## Live Catalog Feeds\n- Updated dynamically at the edge with zero origin latency.',
});
