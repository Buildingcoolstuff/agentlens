/**
 * Drop-in Cloudflare Worker Template (@agentlens/runtime/edge)
 *
 * Serves dynamic /llms.txt, /llms-full.txt, /.well-known/brand-facts.json,
 * and negotiates clean Markdown when AI Search Crawlers (OAI-SearchBot,
 * Claude-SearchBot, PerplexityBot) visit HTML routes.
 */
import { createCloudflareWorkerHandler } from '@agentlens/runtime/edge';
import { FactsConfigSchema } from '@agentlens/schema';
import factsConfig from '../garuda-storefront/facts.config.json';

export default createCloudflareWorkerHandler({
  config: FactsConfigSchema.parse(factsConfig),
  negotiateOnAiBot: true,
  negotiateOnAcceptMarkdown: true,
  extraSections: ({ full }) =>
    full
      ? '## Dynamic Inventory Snapshot\n- Garuda Velocity X9: 14 pairs in stock ($249.00 USD)'
      : undefined,
});
