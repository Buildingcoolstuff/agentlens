/**
 * Three-Layer AI Arrival & Intent Detection (detection.ts)
 */

export interface AiArrivalContext {
  isAiArrival: boolean;
  source: string | null;
  detectionLayer: 1 | 2 | 3 | null;
  targetSection: string | null;
  targetHeading: string | null;
}

export interface AiArrivalEvent {
  source: string | null;
  layer: 1 | 2 | 3 | null;
  targetSection: string | null;
  targetHeading: string | null;
  pathname: string;
  timestamp: string;
}

export const SESSION_ARRIVAL_STORAGE_KEY = 'agentlens:ai_arrivals';

const AI_DOMAINS = [
  'chatgpt.com',
  'openai.com',
  'perplexity.ai',
  'gemini.google.com',
  'claude.ai',
  'anthropic.com',
  'copilot.microsoft.com',
  'bing.com',
];

/**
 * Layer 1: Explicit Referrer & UTM parameter detection
 */
export function detectExplicitReferrer(): { detected: boolean; source: string | null } {
  if (typeof window === 'undefined') return { detected: false, source: null };

  try {
    const params = new URLSearchParams(window.location.search);
    let utmSource = params.get('utm_source')?.toLowerCase();
    let utmMedium = params.get('utm_medium')?.toLowerCase();

    // Check hash for SPA hash-routed URLs (e.g. /#/product?utm_source=perplexity.ai)
    if (!utmSource && window.location.hash && window.location.hash.includes('?')) {
      const hashQuery = window.location.hash.slice(window.location.hash.indexOf('?') + 1);
      if (hashQuery) {
        const hashParams = new URLSearchParams(hashQuery);
        utmSource = hashParams.get('utm_source')?.toLowerCase();
        utmMedium = hashParams.get('utm_medium')?.toLowerCase();
      }
    }

    // Match explicit AI domain in utm_source (token/domain exact or subdomain match)
    if (utmSource) {
      for (const domain of AI_DOMAINS) {
        const brandSlug = domain.split('.')[0] || '';
        if (
          utmSource === domain ||
          utmSource === brandSlug ||
          new RegExp(`(?:^|[._-])${brandSlug}(?:$|[._-])`, 'i').test(utmSource)
        ) {
          return { detected: true, source: domain };
        }
      }
    }

    // Match generic ai-search medium
    if (utmMedium === 'ai-search') {
      return { detected: true, source: utmSource || 'ai-search' };
    }

    const referrer = document.referrer ? new URL(document.referrer).hostname.toLowerCase().replace(/\.+$/, '') : '';
    for (const domain of AI_DOMAINS) {
      if (referrer === domain || referrer.endsWith(`.${domain}`)) {
        return { detected: true, source: domain };
      }
    }
  } catch {
    // URL parsing fallback
  }

  return { detected: false, source: null };
}

/**
 * Layer 2: Text Fragment & Scroll-Y Landing Inference
 */
export function detectLandingInference(): {
  detected: boolean;
  targetSection: string | null;
  targetHeading: string | null;
} {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { detected: false, targetSection: null, targetHeading: null };
  }

  // Check Text Fragment (Chrome / Edge / Safari support #:~:text=)
  const hash = window.location.hash;
  const hasTextDirective = hash.includes(':~:text=');
  const hasInitialScroll = window.scrollY > 8 || document.documentElement.scrollTop > 8;

  // Probe target element at upper-third viewport line when available
  const probeX = window.innerWidth / 2;
  const probeY = window.innerHeight * 0.33;
  const el =
    typeof document.elementFromPoint === 'function'
      ? document.elementFromPoint(probeX, probeY)
      : null;

  let targetSection: string | null = null;
  let targetHeading: string | null = null;

  if (el) {
    const sectionEl = el.closest('[data-agent-section]');
    if (sectionEl) {
      targetSection = sectionEl.getAttribute('data-agent-section');
    }

    const headingEl = el.closest('h1, h2, h3') || document.querySelector('h1, h2, h3');
    if (headingEl) {
      targetHeading = headingEl.textContent?.trim().slice(0, 60) || null;
    }
  }

  // Hash-anchor / declarative [data-agent-section] fallback for headless/DOM environments
  if (!targetSection && hash && hash.startsWith('#') && !hash.includes(':~:text=') && !hash.includes('?')) {
    const hashId = hash.slice(1).trim();
    if (hashId) {
      const anchored = document.getElementById(hashId);
      let sectionFromHash: Element | null = anchored?.closest('[data-agent-section]') ?? null;
      if (!sectionFromHash) {
        try {
          const escapedAttr =
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
              ? CSS.escape(hashId)
              : hashId.replace(/(["\\])/g, '\\$1');
          sectionFromHash = document.querySelector(`[data-agent-section="${escapedAttr}"]`);
        } catch {
          sectionFromHash = null;
        }
      }
      if (sectionFromHash) {
        targetSection = sectionFromHash.getAttribute('data-agent-section');
      }
    }
  }

  if (!targetSection) {
    const firstSection = document.querySelector('[data-agent-section]');
    if (firstSection) {
      targetSection = firstSection.getAttribute('data-agent-section');
    }
  }

  if (!targetHeading) {
    const headingEl = document.querySelector('h1, h2, h3');
    if (headingEl) {
      targetHeading = headingEl.textContent?.trim().slice(0, 60) || null;
    }
  }

  if (!hasTextDirective && !hasInitialScroll) {
    return { detected: false, targetSection, targetHeading };
  }

  return {
    detected: true,
    targetSection,
    targetHeading,
  };
}

/**
 * Layer 3: User Input Latch (cancels if human already interacted before rAF)
 */
export function createInputLatch(onLatch: () => void): () => void {
  if (typeof window === 'undefined') return () => {};

  let latched = false;

  const handleInput = () => {
    if (!latched) {
      latched = true;
      cleanup();
      onLatch();
    }
  };

  const cleanup = () => {
    window.removeEventListener('scroll', handleInput, { capture: true });
    window.removeEventListener('pointerdown', handleInput, { capture: true });
    window.removeEventListener('keydown', handleInput, { capture: true });
    window.removeEventListener('wheel', handleInput, { capture: true });
  };

  window.addEventListener('scroll', handleInput, { capture: true, passive: true });
  window.addEventListener('pointerdown', handleInput, { capture: true, passive: true });
  window.addEventListener('keydown', handleInput, { capture: true, passive: true });
  window.addEventListener('wheel', handleInput, { capture: true, passive: true });

  return cleanup;
}

/**
 * Runs 3-layer arrival detection.
 */
export function analyzeArrival(): AiArrivalContext {
  const l1 = detectExplicitReferrer();
  if (l1.detected) {
    const l2 = detectLandingInference();
    return {
      isAiArrival: true,
      source: l1.source,
      detectionLayer: 1,
      targetSection: l2.targetSection,
      targetHeading: l2.targetHeading,
    };
  }

  const l2 = detectLandingInference();
  if (l2.detected) {
    return {
      isAiArrival: true,
      source: 'text-fragment-or-scroll-target',
      detectionLayer: 2,
      targetSection: l2.targetSection,
      targetHeading: l2.targetHeading,
    };
  }

  return {
    isAiArrival: false,
    source: null,
    detectionLayer: null,
    targetSection: null,
    targetHeading: null,
  };
}

/**
 * Creates a telemetry-free AI arrival payload for site-owner analytics callbacks.
 */
export function createAiArrivalEvent(
  context: AiArrivalContext,
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '/'
): AiArrivalEvent {
  return {
    source: context.source,
    layer: context.detectionLayer,
    targetSection: context.targetSection,
    targetHeading: context.targetHeading,
    pathname,
    timestamp: new Date().toISOString(),
  };
}

function getSafeSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads lightweight privacy-first AI arrival events recorded in sessionStorage only.
 */
export function getSessionArrivals(): AiArrivalEvent[] {
  const storage = getSafeSessionStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SESSION_ARRIVAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AiArrivalEvent[]) : [];
  } catch {
    return [];
  }
}

/**
 * Appends an AI arrival event strictly to sessionStorage (zero cookies, zero network beacons).
 */
export function recordSessionArrival(
  event: AiArrivalEvent,
  maxEntries = 20
): AiArrivalEvent[] {
  const storage = getSafeSessionStorage();
  if (!storage) return [];
  try {
    const existing = getSessionArrivals();
    const updated = maxEntries <= 0 ? [] : [...existing, event].slice(-maxEntries);
    storage.setItem(SESSION_ARRIVAL_STORAGE_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

/**
 * Clears in-tab sessionStorage arrival history.
 */
export function clearSessionArrivals(): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(SESSION_ARRIVAL_STORAGE_KEY);
  } catch {
    // ignore storage access errors
  }
}
