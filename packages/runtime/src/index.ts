export * from './detection.js';
export * from './ui.js';
export * from './webmcp.js';

import {
  analyzeArrival,
  createAiArrivalEvent,
  createInputLatch,
  recordSessionArrival,
  type AiArrivalEvent,
} from './detection.js';
import { extractPageFacts, mountContinuityBar } from './ui.js';
import { registerWebMcpBridge } from './webmcp.js';

export interface AgentLensRuntimeOptions {
  /** Telemetry-free hook invoked locally when an AI search arrival is detected */
  onAiArrival?: (event: AiArrivalEvent) => void;
  /** Persist AI arrival event to window.sessionStorage only (default: true) */
  recordInSession?: boolean;
  /** Mount the Zero-CLS Floating Continuity Bar when AI arrival is detected (default: true) */
  mountBar?: boolean;
  /** Register W3C WebMCP navigator.modelContext tools (default: true) */
  registerWebMcp?: boolean;
}

/**
 * Initializes the full AgentLens Runtime:
 *  1. Registers W3C WebMCP tools if browser supports navigator.modelContext
 *  2. Evaluates 3-layer AI arrival detection
 *  3. Emits privacy-first onAiArrival event & sessionStorage record
 *  4. Mounts the zero-CLS Continuity Bar if AI intent is detected
 */
export function initAgentLensRuntime(
  options: AgentLensRuntimeOptions = {}
): () => void {
  if (typeof window === 'undefined') return () => {};

  if (options.registerWebMcp !== false) {
    registerWebMcpBridge();
  }

  const arrival = analyzeArrival();
  if (!arrival.isAiArrival) {
    return () => {};
  }

  const arrivalEvent = createAiArrivalEvent(arrival);
  if (options.recordInSession !== false) {
    recordSessionArrival(arrivalEvent);
  }

  if (typeof options.onAiArrival === 'function') {
    try {
      options.onAiArrival(arrivalEvent);
    } catch {
      // Never allow user analytics callbacks to disrupt continuity mounting
    }
  }

  if (options.mountBar === false) {
    return () => {};
  }

  let cancelled = false;
  let cleanupBar: (() => void) | null = null;
  let rafId: number | null = null;

  const cancelLatch = createInputLatch(() => {
    cancelled = true;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  });

  const onReady = () => {
    if (cancelled) return;
    const facts = extractPageFacts();
    if (cancelled) return;
    cleanupBar = mountContinuityBar(facts);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
  } else {
    rafId = requestAnimationFrame(onReady);
  }

  return () => {
    cancelled = true;
    cancelLatch();
    document.removeEventListener('DOMContentLoaded', onReady);
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (cleanupBar) cleanupBar();
  };
}
