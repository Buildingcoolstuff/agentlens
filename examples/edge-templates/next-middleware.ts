/**
 * Drop-in Next.js / Vercel Edge Middleware Template (`middleware.ts`)
 */
import { NextResponse, type NextRequest } from 'next/server';
import { createAgentLensEdgeMiddleware } from '@agentlens/runtime/edge';
import { FactsConfigSchema } from '@agentlens/schema';
import factsConfig from '../garuda-storefront/facts.config.json';

const handleAgentLensEdge = createAgentLensEdgeMiddleware({
  config: FactsConfigSchema.parse(factsConfig),
  negotiateOnAiBot: true,
  negotiateOnAcceptMarkdown: true,
});

export async function middleware(request: NextRequest) {
  const agentResponse = await handleAgentLensEdge(request);
  if (agentResponse) {
    return agentResponse;
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/llms.txt', '/llms-full.txt', '/.well-known/brand-facts.json', '/products/:path*'],
};
