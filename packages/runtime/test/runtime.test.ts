// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearSessionArrivals,
  detectExplicitReferrer,
  escapeHtml,
  extractPageFacts,
  getSessionArrivals,
  initAgentLensRuntime,
  mountContinuityBar,
  registerWebMcpBridge,
  type AiArrivalEvent,
} from '../src/index.js';

describe('@agentlens/runtime — AI Continuity & Arrival Detection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    clearSessionArrivals();
    // Reset window.__AGENTLENS_FACTS__
    delete (window as unknown as { __AGENTLENS_FACTS__?: unknown }).__AGENTLENS_FACTS__;
    window.location.href = 'https://example.com/';
  });

  it('detects AI arrival via explicit query parameters (utm_source)', () => {
    Object.defineProperty(window, 'location', {
      value: new URL('https://example.com/product?utm_source=chatgpt.com&utm_medium=ai-search'),
      writable: true,
      configurable: true,
    });

    const res = detectExplicitReferrer();
    expect(res.detected).toBe(true);
    expect(res.source).toBe('chatgpt.com');
  });

  it('detects AI arrival via SPA hash routes (Issue #20)', () => {
    Object.defineProperty(window, 'location', {
      value: new URL('https://example.com/#/product?utm_source=perplexity.ai&utm_medium=ai-search'),
      writable: true,
      configurable: true,
    });

    const res = detectExplicitReferrer();
    expect(res.detected).toBe(true);
    expect(res.source).toBe('perplexity.ai');
  });

  it('escapes single-quotes and HTML entities for attribute safety (Issue #21)', () => {
    const rawInput = `<script>alert('xss');</script> "Hello" & 'World'`;
    const escaped = escapeHtml(rawInput);

    expect(escaped).not.toContain('<');
    expect(escaped).not.toContain('>');
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("'");
    expect(escaped).toContain('&#39;');
    expect(escaped).toContain('&quot;');
    expect(escaped).toContain('&amp;');
  });

  it('extracts facts from window.__AGENTLENS_FACTS__ if present', () => {
    (window as unknown as { __AGENTLENS_FACTS__: unknown }).__AGENTLENS_FACTS__ = {
      entity: { name: 'Garuda Footwear' },
      offerings: [{ name: 'Garuda Velocity X9', price: 249, priceCurrency: '$' }],
      ncs: {
        constraints: [
          { capability: 'waterproof', statement: 'Not waterproof.' },
        ],
      },
    };

    const facts = extractPageFacts();
    expect(facts.title).toBe('Garuda Footwear');
    expect(facts.price).toBe('$249');
    expect(facts.boundaries).toContain('Not Waterproof');
  });

  it('mounts Shadow-DOM floating continuity bar with zero layout shift styles', () => {
    const data = {
      title: 'Garuda Velocity X9',
      price: '$249.00',
      verifiedAsOf: '2026-10-31',
      boundaries: ['Not Waterproof', 'Dry Road Only'],
      jumpChips: [{ label: 'Specs', selectorOrHash: '#specs' }],
    };

    const unmount = mountContinuityBar(data);
    const host = document.getElementById('agentlens-continuity-host');
    expect(host).not.toBeNull();
    // Verify zero layout shift CSS containment
    expect(host?.style.contain).toBe('layout paint');
    expect(host?.style.position).toBe('fixed');
    expect(host?.shadowRoot).not.toBeNull();

    // Verify card content inside shadow root
    const card = host?.shadowRoot?.querySelector('.card');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Garuda Velocity X9');
    expect(card?.textContent).toContain('$249.00');

    // Test unmount
    unmount();
    expect(document.getElementById('agentlens-continuity-host')).toBeNull();
  });

  it('handles WebMCP navigator.modelContext registration gracefully', () => {
    // Should not throw even if navigator.modelContext is undefined in happy-dom
    const registered = registerWebMcpBridge();
    expect(typeof registered).toBe('boolean');
  });

  it('fires telemetry-free onAiArrival hook and records session-only history (Issue #9)', () => {
    document.body.innerHTML = `
      <main>
        <section id="pricing" data-agent-section="pricing">
          <h2>Enterprise Pricing</h2>
          <p>$199 USD</p>
        </section>
      </main>
    `;

    Object.defineProperty(window, 'location', {
      value: new URL('https://example.com/pricing?utm_source=chatgpt.com#pricing'),
      writable: true,
      configurable: true,
    });

    const events: AiArrivalEvent[] = [];
    const cleanup = initAgentLensRuntime({
      mountBar: false,
      onAiArrival: (evt) => events.push(evt),
    });

    expect(events.length).toBe(1);
    expect(events[0]?.source).toBe('chatgpt.com');
    expect(events[0]?.layer).toBe(1);
    expect(events[0]?.targetSection).toBe('pricing');
    expect(events[0]?.pathname).toBe('/pricing');

    const stored = getSessionArrivals();
    expect(stored.length).toBe(1);
    expect(stored[0]?.source).toBe('chatgpt.com');
    cleanup();
  });

  it('isolates exceptions thrown by custom onAiArrival analytics callbacks', () => {
    Object.defineProperty(window, 'location', {
      value: new URL('https://example.com/specs?utm_source=perplexity.ai'),
      writable: true,
      configurable: true,
    });

    expect(() =>
      initAgentLensRuntime({
        mountBar: false,
        onAiArrival: () => {
          throw new Error('Analytics provider unavailable');
        },
      })
    ).not.toThrow();
    expect(getSessionArrivals().length).toBe(1);
  });
});
