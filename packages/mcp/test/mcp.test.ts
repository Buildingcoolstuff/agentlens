import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer } from '../src/server.js';

function createLocalTransportPair(): [Transport, Transport] {
  let clientTransport!: Transport;
  let serverTransport!: Transport;

  clientTransport = {
    async start() {},
    async send(message: JSONRPCMessage) {
      queueMicrotask(() => serverTransport.onmessage?.(message));
    },
    async close() {
      clientTransport.onclose?.();
      serverTransport.onclose?.();
    },
  };

  serverTransport = {
    async start() {},
    async send(message: JSONRPCMessage) {
      queueMicrotask(() => clientTransport.onmessage?.(message));
    },
    async close() {
      serverTransport.onclose?.();
      clientTransport.onclose?.();
    },
  };

  return [clientTransport, serverTransport];
}

describe('@agentlens/mcp — Local Stdio Server', () => {
  it('instantiates the MCP server successfully', () => {
    const server = createMcpServer();
    expect(server).toBeDefined();
  });

  it('exposes the deterministic GEO tools over MCP JSON-RPC', async () => {
    const server = createMcpServer();
    const client = new Client({ name: 'mcp-test-client', version: '1.0.0' }, { capabilities: {} });
    const [clientTransport, serverTransport] = createLocalTransportPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const res = await client.listTools();
      expect(res.tools.length).toBe(5);
      const toolNames = res.tools.map((t) => t.name);
      expect(toolNames).toContain('audit_url_or_html');
      expect(toolNames).toContain('extract_ghost_csr_elements');
      expect(toolNames).toContain('compile_brand_facts');
      expect(toolNames).toContain('verify_claim_against_ncs');
      expect(toolNames).toContain('generate_ssr_refactor_plan');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('verifies claims deterministically via verify_claim_against_ncs handler', async () => {
    const server = createMcpServer();
    const client = new Client({ name: 'mcp-test-client', version: '1.0.0' }, { capabilities: {} });
    const [clientTransport, serverTransport] = createLocalTransportPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const ncs = {
        schemaVersion: 'ncs:v1' as const,
        constraints: [
          {
            id: 'nc-waterproof',
            capability: 'waterproof',
            value: false as const,
            modality: 'cannot' as const,
            statement: 'No. The shoe is not waterproof.',
            asOf: '2026-10-01',
            reviewBy: '2027-10-01',
            evidence: 'https://example.com',
            aliases: ['water resistance', 'rain proof'],
          },
        ],
        closedWorld: [],
      };

      const res = await client.callTool({
        name: 'verify_claim_against_ncs',
        arguments: {
          claim: 'This shoe is 100% waterproof for running in deep puddles.',
          ncs,
        },
      });

      const content = res.content as Array<{ text: string }>;
      const parsed = JSON.parse(content[0]!.text) as { status: string; confidence: number };
      expect(parsed.status).toBe('contradicted');
      expect(parsed.confidence).toBe(1.0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
