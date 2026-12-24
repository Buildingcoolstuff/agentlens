// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { registerWebMcpBridge, type WebMcpTool } from '../src/webmcp.js';

type ModelContextMock = {
  registerClientTools?: (tools: WebMcpTool[]) => void;
  registerTool?: (tool: WebMcpTool) => void;
  provideContext?: (key: string, value: unknown) => void;
};

describe('@agentlens/runtime — W3C WebMCP Bridge', () => {
  const win = window as unknown as { __AGENTLENS_FACTS__?: Record<string, unknown> };

  function setModelContext(value: ModelContextMock | undefined): void {
    Object.defineProperty(navigator, 'modelContext', {
      value,
      configurable: true,
      writable: true,
    });
  }

  beforeEach(() => {
    delete win.__AGENTLENS_FACTS__;
    setModelContext(undefined);
  });

  afterEach(() => {
    delete win.__AGENTLENS_FACTS__;
    setModelContext(undefined);
  });

  it('returns false gracefully when navigator.modelContext is unavailable', () => {
    expect(registerWebMcpBridge()).toBe(false);
  });

  it('registers all 3 WebMCP tools via registerClientTools and evaluates handlers against page facts', async () => {
    win.__AGENTLENS_FACTS__ = {
      entity: { name: 'Garuda Athletics' },
      offerings: [
        {
          id: 'velocity-x9',
          name: 'Velocity X9',
          price: 249,
          priceCurrency: 'USD',
          availability: 'InStock',
        },
      ],
      ncs: {
        schemaVersion: 'ncs:v1',
        constraints: [
          {
            id: 'nc-waterproof',
            capability: 'waterproof',
            value: false,
            statement: 'No. Velocity X9 is not waterproof.',
            aliases: ['waterproof', 'rain proof'],
          },
        ],
      },
    };

    let registeredTools: WebMcpTool[] = [];
    const contextCalls: Array<{ key: string; value: unknown }> = [];

    setModelContext({
      registerClientTools(tools) {
        registeredTools = tools;
      },
      provideContext(key, value) {
        contextCalls.push({ key, value });
      },
    });

    expect(registerWebMcpBridge()).toBe(true);
    expect(registeredTools.map((t) => t.name)).toEqual([
      'get_verified_brand_facts',
      'check_product_compatibility',
      'get_live_offer',
    ]);
    expect(contextCalls.length).toBe(1);
    expect(contextCalls[0]?.key).toBe('agentlens:facts');

    const factsResult = await registeredTools[0]!.handler({});
    expect(factsResult).toEqual(win.__AGENTLENS_FACTS__);

    const compatUnsupported = await registeredTools[1]!.handler({ capability: 'waterproof' });
    expect(compatUnsupported).toMatchObject({
      supported: false,
      statement: 'No. Velocity X9 is not waterproof.',
    });

    const compatEmpty = await registeredTools[1]!.handler({});
    expect(compatEmpty).toMatchObject({
      supported: 'unknown',
    });

    const compatUnknown = await registeredTools[1]!.handler({ capability: 'carbon plate' });
    expect(compatUnknown).toMatchObject({ supported: 'unknown' });

    const offerRes = await registeredTools[2]!.handler({});
    expect(offerRes).toBeDefined();
  });

  it('falls back to singular registerTool when registerClientTools is absent', () => {
    const individualNames: string[] = [];
    setModelContext({
      registerTool(tool) {
        individualNames.push(tool.name);
      },
    });

    expect(registerWebMcpBridge()).toBe(true);
    expect(individualNames).toEqual([
      'get_verified_brand_facts',
      'check_product_compatibility',
      'get_live_offer',
    ]);
  });

  it('isolates exceptions thrown by modelContext registration and returns false', () => {
    setModelContext({
      registerClientTools() {
        throw new Error('Permissions policy blocked WebMCP');
      },
    });

    expect(() => registerWebMcpBridge()).not.toThrow();
    expect(registerWebMcpBridge()).toBe(false);
  });
});
