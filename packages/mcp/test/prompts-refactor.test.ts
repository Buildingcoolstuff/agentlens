import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_PROMPTS,
  createMcpServer,
  generateSsrRefactorPlan,
  getPromptDefinitionResult,
} from '../src/index.js';

function createMemoryTransportPair(): [Transport, Transport] {
  let left!: Transport;
  let right!: Transport;

  left = {
    async start() {},
    async send(message: JSONRPCMessage) {
      queueMicrotask(() => right.onmessage?.(message));
    },
    async close() {
      left.onclose?.();
      right.onclose?.();
    },
  };

  right = {
    async start() {},
    async send(message: JSONRPCMessage) {
      queueMicrotask(() => left.onmessage?.(message));
    },
    async close() {
      right.onclose?.();
      left.onclose?.();
    },
  };

  return [left, right];
}

describe('@agentlens/mcp — Prompt Templates & SSR Refactor Tool', () => {
  const emptyShellRaw = '<!doctype html><html><body><div id="root"></div></body></html>';
  const fillerSpecs = Array.from(
    { length: 45 },
    (_, i) => `Specification detail ${i + 1}: dry-road carbon plate traction metric.`
  ).join(' ');
  const richHydrated =
    `<!doctype html><html><body><main><h1>Garuda Velocity X9</h1><p>Price: $189 USD, weight 210 g.</p><p>${fillerSpecs}</p></main></body></html>`;

  it('generates deterministic SSR hoisting plan from Dual-DOM diff', () => {
    const plan = generateSsrRefactorPlan({
      rawHtml: emptyShellRaw,
      hydratedHtml: richHydrated,
      url: 'https://garuda.example.com/velocity-x9',
      framework: 'nextjs',
    });

    expect(plan.framework).toBe('nextjs');
    expect(plan.hydrationMetrics.isEmptyCsrShell).toBe(true);
    expect(plan.ghostElementsCount).toBeGreaterThan(0);
    expect(plan.steps.some((step) => step.priority === 'critical')).toBe(true);
    expect(plan.codeSnippet).toContain('@agentlens/next');
  });

  it('renders prompt definitions and validates required prompt arguments', () => {
    expect(MCP_PROMPTS.map((p) => p.name)).toEqual(['audit_page_geo', 'fix_ssr_ghost_elements']);

    const auditPrompt = getPromptDefinitionResult('audit_page_geo', {
      url: 'https://example.com/pricing',
      framework: 'astro',
    });
    expect(auditPrompt.messages[0]?.content.text).toContain('https://example.com/pricing');
    expect(auditPrompt.messages[0]?.content.text).toContain('generate_ssr_refactor_plan');

    const fixPrompt = getPromptDefinitionResult('fix_ssr_ghost_elements', {
      componentPath: 'app/pricing/page.tsx',
      framework: 'nextjs',
    });
    expect(fixPrompt.messages[0]?.content.text).toContain('app/pricing/page.tsx');

    expect(() => getPromptDefinitionResult('audit_page_geo', {})).toThrow(
      /Missing required prompt argument/
    );
    expect(() => getPromptDefinitionResult('nonexistent_prompt', {})).toThrow(/Unknown prompt/);
  });

  it('serves all 5 tools and 2 prompts end-to-end over MCP JSON-RPC', async () => {
    const server = createMcpServer();
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    const [clientTransport, serverTransport] = createMemoryTransportPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const toolsResult = await client.listTools();
      expect(toolsResult.tools.map((t) => t.name)).toEqual([
        'audit_url_or_html',
        'extract_ghost_csr_elements',
        'compile_brand_facts',
        'verify_claim_against_ncs',
        'generate_ssr_refactor_plan',
      ]);

      const promptsResult = await client.listPrompts();
      expect(promptsResult.prompts.map((p) => p.name)).toEqual([
        'audit_page_geo',
        'fix_ssr_ghost_elements',
      ]);

      const resolvedPrompt = await client.getPrompt({
        name: 'audit_page_geo',
        arguments: { url: 'https://garuda.example.com', framework: 'vite' },
      });
      expect(resolvedPrompt.messages).toHaveLength(1);
      expect(resolvedPrompt.messages[0]?.role).toBe('user');

      const toolCallResult = await client.callTool({
        name: 'generate_ssr_refactor_plan',
        arguments: {
          rawHtml: emptyShellRaw,
          hydratedHtml: richHydrated,
          framework: 'vite',
        },
      });
      const textBlock = (toolCallResult.content as Array<{ type: string; text: string }>)[0];
      expect(textBlock?.type).toBe('text');
      const parsedPlan = JSON.parse(textBlock!.text) as {
        framework: string;
        codeSnippet: string;
        ghostElementsCount: number;
      };
      expect(parsedPlan.framework).toBe('vite');
      expect(parsedPlan.codeSnippet).toContain('@agentlens/vite');
      expect(parsedPlan.ghostElementsCount).toBeGreaterThan(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
