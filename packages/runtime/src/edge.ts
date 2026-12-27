/**
 * AgentLens Edge Middleware & Dynamic /llms.txt Content Negotiation (@agentlens/runtime/edge)
 *
 * Pure Web Standards implementation (Request, Response, Headers, ReadableStream).
 * Zero Node.js built-ins: runs natively on Cloudflare Workers, Vercel Edge, Next.js Edge/App Router, Deno, and Bun.
 */

import {
  auditAndScore,
  buildShieldsEndpointJson,
  generateJsonLdGraph,
  generateLlmsTxt,
  generateSvgBadge,
  generateUnavailableBadge,
  KNOWN_AI_BOTS,
  readResponseTextWithLimit,
  safeFetchWithGuards,
  validatePublicHttpUrl,
  type BadgeStyle,
  type BotCategory,
} from '@agentlens/core';
import type { FactsConfig } from '@agentlens/schema';

export type EdgeBotCategory = BotCategory | 'custom';

export interface AiBotDetectionResult {
  isAiBot: boolean;
  botName: string | null;
  category: EdgeBotCategory | null;
  prefersMarkdown: boolean;
  userAgent: string;
}

export interface DetectBotOptions {
  /** Match AI search indexers such as OAI-SearchBot, Claude-SearchBot, PerplexityBot (default: true) */
  includeSearchBots?: boolean;
  /** Match real-time user-action fetchers such as ChatGPT-User, Claude-User, Perplexity-User (default: true) */
  includeUserFetchers?: boolean;
  /** Match foundational training bots such as GPTBot, ClaudeBot, CCBot (default: false) */
  includeTrainingBots?: boolean;
  /** Additional custom user-agent substrings to treat as AI bots */
  customBots?: string[];
}

export interface EdgeResolverContext {
  request: Request;
  url: URL;
  pathname: string;
  full: boolean;
  bot: AiBotDetectionResult;
}

export type LlmsContentSource = string | FactsConfig | ReadableStream<Uint8Array>;

export interface LlmsRouteHandlerOptions {
  /** Static FactsConfig or async resolver returning FactsConfig */
  config?: FactsConfig | ((ctx: EdgeResolverContext) => Promise<FactsConfig> | FactsConfig);
  /** Pre-compiled llms.txt string or async content/stream resolver */
  llmsTxt?:
    | string
    | ((ctx: EdgeResolverContext) => Promise<LlmsContentSource> | LlmsContentSource);
  /** Optional dynamic catalog/documentation sections appended when serving /llms-full.txt or extra routes */
  extraSections?:
    | string
    | ((ctx: EdgeResolverContext) => Promise<string | undefined> | string | undefined);
  /** Serve expanded /llms-full.txt output (includes canonical JSON-LD graph & extra sections; default: false) */
  full?: boolean;
  /** Deterministic verification timestamp override */
  timestamp?: string;
  /** Content-Type response header (default: text/markdown; charset=utf-8) */
  contentType?: string;
  /** Cache-Control header (default: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400) */
  cacheControl?: string;
  /** Stream chunk size in bytes when chunking string payloads (default: 16384) */
  chunkSize?: number;
}

export interface AgentLensEdgeMiddlewareOptions extends LlmsRouteHandlerOptions {
  /** Negotiate markdown response when an AI crawler hits arbitrary HTML routes (default: true) */
  negotiateOnAiBot?: boolean;
  /** Also negotiate when HTTP Accept header explicitly prioritizes text/markdown (default: true) */
  negotiateOnAcceptMarkdown?: boolean;
  /** Bot classification rules */
  botDetection?: DetectBotOptions;
  /** Optional per-route markdown generator for negotiated AI crawler page requests */
  resolvePageMarkdown?: (
    ctx: EdgeResolverContext
  ) => Promise<LlmsContentSource | null | undefined> | LlmsContentSource | null | undefined;
  /** Explicit URL pathnames handled for llms endpoints */
  paths?: {
    llmsTxt?: string;
    llmsFullTxt?: string;
    brandFacts?: string;
  };
}

const DEFAULT_CACHE_CONTROL =
  'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

// Match longest bot token first so specific agents (e.g. google-extended, claude-searchbot) take precedence
const SORTED_BOT_ENTRIES = Object.entries(KNOWN_AI_BOTS).sort(
  ([a], [b]) => b.length - a.length
);

function readHeaders(
  input: Request | Headers | string | null | undefined
): { userAgent: string; accept: string } {
  if (!input) {
    return { userAgent: '', accept: '' };
  }
  if (typeof input === 'string') {
    return { userAgent: input, accept: '' };
  }
  if (input instanceof Headers) {
    return {
      userAgent: input.get('user-agent') ?? '',
      accept: input.get('accept') ?? '',
    };
  }
  return {
    userAgent: input.headers.get('user-agent') ?? '',
    accept: input.headers.get('accept') ?? '',
  };
}

function parseAcceptQuality(header: string, targetMedia: string): number | null {
  let best: number | null = null;
  for (const part of header.toLowerCase().split(',')) {
    const segments = part.trim().split(';').map((s) => s.trim());
    const media = segments[0];
    if (media !== targetMedia) continue;
    let q = 1.0;
    for (const param of segments.slice(1)) {
      if (param.startsWith('q=')) {
        const parsedQ = parseFloat(param.slice(2));
        if (Number.isFinite(parsedQ)) {
          q = Math.max(0, Math.min(1, parsedQ));
        }
      }
    }
    if (best === null || q > best) {
      best = q;
    }
  }
  return best;
}

function acceptsMarkdownOverHtml(acceptHeader: string): boolean {
  if (!acceptHeader) return false;
  const mdQ = parseAcceptQuality(acceptHeader, 'text/markdown');
  if (mdQ === null || mdQ <= 0) return false;
  const htmlQ = parseAcceptQuality(acceptHeader, 'text/html');
  if (htmlQ === null) return true;
  if (mdQ !== htmlQ) return mdQ > htmlQ;
  return acceptHeader.toLowerCase().indexOf('text/markdown') < acceptHeader.toLowerCase().indexOf('text/html');
}

/**
 * Deterministically inspects User-Agent and Accept headers for AI crawler negotiation.
 */
export function detectAiBotRequest(
  input: Request | Headers | string | null | undefined,
  options: DetectBotOptions = {}
): AiBotDetectionResult {
  const { userAgent, accept } = readHeaders(input);
  const lowerUa = userAgent.toLowerCase();
  const includeSearchBots = options.includeSearchBots ?? true;
  const includeUserFetchers = options.includeUserFetchers ?? true;
  const includeTrainingBots = options.includeTrainingBots ?? false;

  if (options.customBots) {
    for (const token of options.customBots) {
      if (token && lowerUa.includes(token.toLowerCase())) {
        return {
          isAiBot: true,
          botName: token,
          category: 'custom',
          prefersMarkdown: true,
          userAgent,
        };
      }
    }
  }

  for (const [token, info] of SORTED_BOT_ENTRIES) {
    if (!lowerUa.includes(token)) continue;

    const categoryEnabled =
      (info.category === 'search' && includeSearchBots) ||
      (info.category === 'user-action' && includeUserFetchers) ||
      (info.category === 'training' && includeTrainingBots);

    if (categoryEnabled) {
      return {
        isAiBot: true,
        botName: info.name,
        category: info.category,
        prefersMarkdown: true,
        userAgent,
      };
    }

    return {
      isAiBot: false,
      botName: info.name,
      category: info.category,
      prefersMarkdown: acceptsMarkdownOverHtml(accept),
      userAgent,
    };
  }

  return {
    isAiBot: false,
    botName: null,
    category: null,
    prefersMarkdown: acceptsMarkdownOverHtml(accept),
    userAgent,
  };
}

/**
 * Synthesizes expanded /llms-full.txt content containing prioritized negative boundaries,
 * offerings, optional dynamic appendices, and a canonical JSON-LD @graph block.
 */
export function buildLlmsFullTxt(
  config: FactsConfig,
  options: {
    timestamp?: string;
    extraSections?: string;
    includeJsonLd?: boolean;
  } = {}
): string {
  const timestamp = options.timestamp ?? new Date().toISOString();
  const parts: string[] = [generateLlmsTxt(config, timestamp).trimEnd()];

  if (options.extraSections && options.extraSections.trim().length > 0) {
    parts.push('');
    parts.push(options.extraSections.trim());
  }

  if (options.includeJsonLd !== false) {
    const graph = generateJsonLdGraph(config, timestamp);
    parts.push('');
    parts.push('## Canonical JSON-LD Graph');
    parts.push('```json');
    parts.push(JSON.stringify(graph, null, 2));
    parts.push('```');
  }

  parts.push('');
  return parts.join('\n');
}

/**
 * Streams a UTF-8 Markdown payload (or pass-through ReadableStream) as a standard Web Response.
 */
export function createLlmsStreamResponse(
  source: string | ReadableStream<Uint8Array>,
  options: {
    status?: number;
    headers?: HeadersInit;
    chunkSize?: number;
    contentType?: string;
    cacheControl?: string;
    botName?: string | null;
    negotiated?: boolean;
    headOnly?: boolean;
  } = {}
): Response {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', options.contentType ?? 'text/markdown; charset=utf-8');
  }
  if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', options.cacheControl ?? DEFAULT_CACHE_CONTROL);
  }
  if (!headers.has('Vary')) {
    headers.set('Vary', 'User-Agent, Accept');
  }
  if (options.negotiated) {
    headers.set('X-AgentLens-Negotiated', '1');
  }
  if (options.botName) {
    headers.set('X-AgentLens-Bot', options.botName);
  }

  if (options.headOnly) {
    if (typeof source !== 'string') {
      void source.cancel().catch(() => {});
    }
    return new Response(null, {
      status: options.status ?? 200,
      headers,
    });
  }

  let bodyStream: ReadableStream<Uint8Array>;
  if (typeof source === 'string') {
    const encoded = new TextEncoder().encode(source);
    const chunkSize = Math.max(256, options.chunkSize ?? 16384);
    let offset = 0;

    bodyStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= encoded.byteLength) {
          controller.close();
          return;
        }
        const nextEnd = Math.min(offset + chunkSize, encoded.byteLength);
        controller.enqueue(encoded.subarray(offset, nextEnd));
        offset = nextEnd;
      },
    });
  } else {
    bodyStream = source;
  }

  return new Response(bodyStream, {
    status: options.status ?? 200,
    headers,
  });
}

async function resolveLlmsPayload(
  options: LlmsRouteHandlerOptions,
  ctx: EdgeResolverContext
): Promise<string | ReadableStream<Uint8Array>> {
  const timestamp = options.timestamp ?? new Date().toISOString();
  const extra =
    typeof options.extraSections === 'function'
      ? await options.extraSections(ctx)
      : options.extraSections;

  if (options.llmsTxt !== undefined) {
    const resolved =
      typeof options.llmsTxt === 'function' ? await options.llmsTxt(ctx) : options.llmsTxt;

    if (typeof resolved === 'string' || resolved instanceof ReadableStream) {
      if (typeof resolved === 'string' && extra && extra.trim().length > 0) {
        return `${resolved.trimEnd()}\n\n${extra.trim()}\n`;
      }
      return resolved;
    }

    if (ctx.full) {
      return buildLlmsFullTxt(resolved, { timestamp, extraSections: extra });
    }
    const base = generateLlmsTxt(resolved, timestamp);
    return extra && extra.trim().length > 0 ? `${base.trimEnd()}\n\n${extra.trim()}\n` : base;
  }

  if (options.config !== undefined) {
    const resolvedConfig =
      typeof options.config === 'function' ? await options.config(ctx) : options.config;
    if (ctx.full) {
      return buildLlmsFullTxt(resolvedConfig, { timestamp, extraSections: extra });
    }
    const base = generateLlmsTxt(resolvedConfig, timestamp);
    return extra && extra.trim().length > 0 ? `${base.trimEnd()}\n\n${extra.trim()}\n` : base;
  }

  throw new Error(
    '[AgentLens Edge] Either "config" or "llmsTxt" must be provided to generate /llms.txt content.'
  );
}

/**
 * Drop-in Next.js App Router / Web Standard Route Handler for `/llms.txt` and `/llms-full.txt`.
 */
export function createLlmsRouteHandler(
  options: LlmsRouteHandlerOptions
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const bot = detectAiBotRequest(request);
    const full = options.full ?? url.pathname.endsWith('/llms-full.txt');

    const ctx: EdgeResolverContext = {
      request,
      url,
      pathname: url.pathname,
      full,
      bot,
    };

    const payload = await resolveLlmsPayload(options, ctx);
    return createLlmsStreamResponse(payload, {
      contentType: options.contentType,
      cacheControl: options.cacheControl,
      chunkSize: options.chunkSize,
      botName: bot.botName,
      negotiated: bot.isAiBot,
      headOnly: request.method.toUpperCase() === 'HEAD',
    });
  };
}

/**
 * Drop-in Next.js App Router / Edge Route Handler for `/.well-known/brand-facts.json`.
 */
export function createBrandFactsRouteHandler(options: {
  config: FactsConfig | ((ctx: EdgeResolverContext) => Promise<FactsConfig> | FactsConfig);
  timestamp?: string;
  cacheControl?: string;
}): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const bot = detectAiBotRequest(request);
    const ctx: EdgeResolverContext = {
      request,
      url,
      pathname: url.pathname,
      full: false,
      bot,
    };

    const config =
      typeof options.config === 'function' ? await options.config(ctx) : options.config;
    const payload = JSON.stringify(
      {
        ...config,
        compiledAt: options.timestamp ?? new Date().toISOString(),
      },
      null,
      2
    );

    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': options.cacheControl ?? DEFAULT_CACHE_CONTROL,
      Vary: 'User-Agent, Accept',
    };

    if (request.method.toUpperCase() === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    return new Response(payload, {
      status: 200,
      headers,
    });
  };
}

/**
 * Creates universal Edge Middleware returning a streamed Response for:
 *  - `/llms.txt` & `/llms-full.txt`
 *  - `/.well-known/brand-facts.json`
 *  - AI Search Bots (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`, etc.) requesting HTML pages
 * Returns `null` when a normal human browser requests a standard route so framework middleware continues cleanly.
 */
export function createAgentLensEdgeMiddleware(
  options: AgentLensEdgeMiddlewareOptions
): (request: Request) => Promise<Response | null> {
  const llmsPath = options.paths?.llmsTxt ?? '/llms.txt';
  const llmsFullPath = options.paths?.llmsFullTxt ?? '/llms-full.txt';
  const brandFactsPath = options.paths?.brandFacts ?? '/.well-known/brand-facts.json';
  const negotiateOnAiBot = options.negotiateOnAiBot ?? true;
  const negotiateOnAcceptMarkdown = options.negotiateOnAcceptMarkdown ?? true;

  return async (request: Request): Promise<Response | null> => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    const headOnly = method === 'HEAD';
    const url = new URL(request.url);
    const bot = detectAiBotRequest(request, options.botDetection);
    const ctx: EdgeResolverContext = {
      request,
      url,
      pathname: url.pathname,
      full: options.full ?? url.pathname === llmsFullPath,
      bot,
    };

    // 1. Dynamic /llms.txt or /llms-full.txt endpoint
    if (url.pathname === llmsPath || url.pathname === llmsFullPath) {
      const payload = await resolveLlmsPayload(options, ctx);
      return createLlmsStreamResponse(payload, {
        contentType: options.contentType,
        cacheControl: options.cacheControl,
        chunkSize: options.chunkSize,
        botName: bot.botName,
        negotiated: true,
        headOnly,
      });
    }

    // 2. Dynamic /.well-known/brand-facts.json endpoint
    if (url.pathname === brandFactsPath && options.config) {
      const handler = createBrandFactsRouteHandler({
        config: options.config,
        timestamp: options.timestamp,
        cacheControl: options.cacheControl,
      });
      return handler(request);
    }

    // 3. Content Negotiation when AI Bot or explicit Accept: text/markdown hits page routes
    const shouldNegotiate =
      (negotiateOnAiBot && bot.isAiBot) ||
      (negotiateOnAcceptMarkdown && bot.prefersMarkdown);

    if (!shouldNegotiate) {
      return null;
    }

    if (options.resolvePageMarkdown) {
      const pageMarkdown = await options.resolvePageMarkdown(ctx);
      if (pageMarkdown === null) {
        return null;
      }
      if (pageMarkdown !== undefined) {
        const rendered =
          typeof pageMarkdown === 'string' || pageMarkdown instanceof ReadableStream
            ? pageMarkdown
            : generateLlmsTxt(pageMarkdown, options.timestamp ?? new Date().toISOString());
        return createLlmsStreamResponse(rendered, {
          contentType: options.contentType,
          cacheControl: options.cacheControl,
          chunkSize: options.chunkSize,
          botName: bot.botName,
          negotiated: true,
          headOnly,
        });
      }
    }

    // Default fallback: stream /llms.txt summary to the AI crawler
    if (options.config || options.llmsTxt) {
      const payload = await resolveLlmsPayload(options, ctx);
      return createLlmsStreamResponse(payload, {
        contentType: options.contentType,
        cacheControl: options.cacheControl,
        chunkSize: options.chunkSize,
        botName: bot.botName,
        negotiated: true,
        headOnly,
      });
    }

    return null;
  };
}

/**
 * Drop-in Cloudflare Worker adapter delegating human traffic to origin fetch.
 */
export function createCloudflareWorkerHandler<Env = unknown>(
  options: AgentLensEdgeMiddlewareOptions,
  originFetch: (request: Request, env?: Env) => Promise<Response> = (req) => fetch(req)
): {
  fetch: (request: Request, env?: Env) => Promise<Response>;
} {
  const middleware = createAgentLensEdgeMiddleware(options);

  return {
    async fetch(request: Request, env?: Env): Promise<Response> {
      const edgeResponse = await middleware(request);
      if (edgeResponse) {
        return edgeResponse;
      }
      return originFetch(request, env);
    },
  };
}

export interface BadgeWorkerOptions {
  /** Default left-side label (default: 'GEO Readiness') */
  defaultLabel?: string;
  /** Default edge Cache-Control TTL (default: 24h) */
  cacheControl?: string;
  /** Upstream fetch timeout in ms (default: 10000) */
  timeoutMs?: number;
  /** Permit fetching localhost/private IP targets (default: false — blocked to prevent SSRF) */
  allowPrivate?: boolean;
}

const SVG_SECURITY_HEADERS = {
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

/**
 * Serverless SVG Badge & Shields.io Endpoint handler (`badge.agentlens.dev/score?url=...`).
 */
export function createBadgeWorkerHandler(options: BadgeWorkerOptions = {}): {
  fetch: (request: Request) => Promise<Response>;
} {
  const cacheControl =
    options.cacheControl ?? 'public, max-age=86400, s-maxage=86400';
  const timeoutMs = options.timeoutMs ?? 10000;

  return {
    async fetch(request: Request): Promise<Response> {
      const reqUrl = new URL(request.url);
      const rawTarget =
        reqUrl.searchParams.get('url') ?? reqUrl.searchParams.get('domain') ?? '';
      const label =
        (reqUrl.searchParams.get('label') ?? options.defaultLabel ?? 'GEO Readiness').slice(
          0,
          40
        ) || 'GEO Readiness';
      const rawStyle = reqUrl.searchParams.get('style');
      const style: BadgeStyle =
        rawStyle === 'flat-square' || rawStyle === 'for-the-badge'
          ? rawStyle
          : 'flat';
      const formatShields =
        reqUrl.searchParams.get('format') === 'shields' ||
        reqUrl.searchParams.get('shields') === '1';

      const emitErrorBadge = (reason: string, status: number): Response => {
        if (formatShields) {
          return new Response(
            JSON.stringify({
              ...buildShieldsEndpointJson(NaN, label),
              message: reason,
            }),
            {
              status,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
                'X-Content-Type-Options': 'nosniff',
              },
            }
          );
        }
        return new Response(generateUnavailableBadge(label, reason, style), {
          status,
          headers: {
            ...SVG_SECURITY_HEADERS,
            'Cache-Control': 'no-store',
          },
        });
      };

      if (!rawTarget.trim()) {
        return emitErrorBadge('missing url', 400);
      }

      let parsedTarget: URL;
      try {
        parsedTarget = validatePublicHttpUrl(rawTarget, {
          allowPrivate: options.allowPrivate ?? false,
        });
      } catch (err) {
        const msg = err instanceof Error && err.message.includes('Private') ? 'blocked' : 'invalid url';
        return emitErrorBadge(msg, 400);
      }

      try {
        const htmlFetch = await safeFetchWithGuards(parsedTarget.toString(), {
          timeoutMs,
          maxRedirects: 3,
          allowPrivate: options.allowPrivate ?? false,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-BadgeBot/1.0; +https://agentlens.dev)',
            Accept: 'text/html,application/xhtml+xml',
          },
        });

        if (!htmlFetch.response.ok) {
          try {
            await htmlFetch.response.body?.cancel();
          } catch {
            // ignore
          }
          return emitErrorBadge('unavailable', 200);
        }

        const rawHtml = await readResponseTextWithLimit(htmlFetch.response, 2 * 1024 * 1024);

        let robotsTxt: string | null = null;
        try {
          const finalOrigin = new URL(htmlFetch.finalUrl).origin;
          const robotsFetch = await safeFetchWithGuards(`${finalOrigin}/robots.txt`, {
            timeoutMs: Math.min(timeoutMs, 5000),
            maxRedirects: 2,
            allowPrivate: options.allowPrivate ?? false,
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; AgentLens-BadgeBot/1.0; +https://agentlens.dev)',
            },
          });
          if (robotsFetch.response.ok) {
            robotsTxt = await readResponseTextWithLimit(robotsFetch.response, 512 * 1024);
          } else {
            try {
              await robotsFetch.response.body?.cancel();
            } catch {
              // ignore
            }
          }
        } catch {
          // robots.txt optional
        }

        const report = auditAndScore({
          targetUrl: htmlFetch.finalUrl,
          rawHtml,
          hydratedHtml: rawHtml,
          robotsTxt,
        });

        const score =
          reqUrl.searchParams.get('metric') === 'sRender'
            ? report.sRender
            : report.sFetch;

        if (formatShields) {
          return new Response(
            JSON.stringify(buildShieldsEndpointJson(score, label)),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': cacheControl,
                'Access-Control-Allow-Origin': '*',
                'X-Content-Type-Options': 'nosniff',
              },
            }
          );
        }

        return new Response(generateSvgBadge(score, { label, style }), {
          status: 200,
          headers: {
            ...SVG_SECURITY_HEADERS,
            'Cache-Control': cacheControl,
          },
        });
      } catch {
        return emitErrorBadge('unavailable', 200);
      }
    },
  };
}
