/**
 * Drop-in Next.js App Router Handler (`app/llms.txt/route.ts`)
 */
import { createLlmsRouteHandler } from '@agentlens/runtime/edge';
import { FactsConfigSchema } from '@agentlens/schema';
import factsConfig from '../garuda-storefront/facts.config.json';

export const runtime = 'edge';

export const GET = createLlmsRouteHandler({
  config: FactsConfigSchema.parse(factsConfig),
  cacheControl: 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
});
