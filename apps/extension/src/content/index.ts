/**
 * AgentLens Content Script (content/index.ts)
 *
 * Runs directly on the target webpage:
 *  - Provides live hydrated DOM (stripped of AgentLens diagnostic overlays)
 *  - Renders visual pulsing neon red overlay for Ghost Elements
 *  - Scrapes DOM entities for 1-click Handoff Fix Bundle
 */

import type { GhostElement } from '@agentlens/schema';

interface AgentLensContentWindow extends Window {
  __AGENTLENS_CONTENT_LOADED__?: boolean;
}

const agentLensWin = window as AgentLensContentWindow;

if (!agentLensWin.__AGENTLENS_CONTENT_LOADED__) {
  agentLensWin.__AGENTLENS_CONTENT_LOADED__ = true;

  let highlightedElements: HTMLElement[] = [];
  let floatingTooltips: HTMLElement[] = [];

  if (!document.getElementById('agentlens-ghost-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'agentlens-ghost-styles';
    styleEl.textContent = `
  @keyframes agentlensGhostPulse {
    0% { box-shadow: 0 0 0 2px #ef4444, 0 0 10px rgba(239, 68, 68, 0.5); }
    50% { box-shadow: 0 0 0 3px #f87171, 0 0 20px rgba(239, 68, 68, 0.8); }
    100% { box-shadow: 0 0 0 2px #ef4444, 0 0 10px rgba(239, 68, 68, 0.5); }
  }
  .agentlens-ghost-highlight {
    animation: agentlensGhostPulse 1.5s infinite ease-in-out !important;
    position: relative !important;
    outline: 2px dashed #ef4444 !important;
    background: rgba(239, 68, 68, 0.08) !important;
  }
  .agentlens-ghost-badge {
    position: absolute !important;
    top: -24px !important;
    left: 0 !important;
    background: #ef4444 !important;
    color: #ffffff !important;
    font-size: 10px !important;
    font-weight: 700 !important;
    font-family: -apple-system, BlinkMacSystemFont, sans-serif !important;
    padding: 2px 6px !important;
    border-radius: 4px !important;
    z-index: 2147483640 !important;
    white-space: nowrap !important;
    box-shadow: 0 2px 8px rgba(0,0,0,0.3) !important;
    pointer-events: none !important;
  }
`;
    document.head?.appendChild(styleEl);
  }

  function clearHighlights() {
    for (const el of highlightedElements) {
      el.classList.remove('agentlens-ghost-highlight');
    }
    for (const tooltip of floatingTooltips) {
      tooltip.remove();
    }
    highlightedElements = [];
    floatingTooltips = [];
  }

  function highlightGhosts(ghosts: GhostElement[]) {
    clearHighlights();
    if (!document.body) return;

    for (const ghost of ghosts) {
      try {
        let target: HTMLElement | null = null;
        if (ghost.selector) {
          const candidate = document.querySelector<HTMLElement>(ghost.selector);
          const ghostText = ghost.text?.trim();
          if (
            candidate &&
            (!ghostText ||
              candidate.textContent?.toLowerCase().includes(ghostText.slice(0, 40).toLowerCase()))
          ) {
            target = candidate;
          }
        }

        // If selector fails or text mismatched, search leaf element by text snippet
        if (!target && ghost.text) {
          const needle = ghost.text.trim();
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
          let node: Node | null;
          while ((node = walker.nextNode())) {
            const el = node as HTMLElement;
            if (el.children.length === 0 && el.textContent?.trim() === needle) {
              target = el;
              break;
            }
          }
        }

        if (target) {
          target.classList.add('agentlens-ghost-highlight');
          highlightedElements.push(target);

          const badge = document.createElement('div');
          badge.className = 'agentlens-ghost-badge';
          badge.textContent = `GHOST: ${ghost.category.toUpperCase()} (${ghost.reason.slice(0, 40)}...)`;
          target.appendChild(badge);
          floatingTooltips.push(badge);
        }
      } catch {
        // Ignore invalid DOM selectors
      }
    }
  }

  function getCleanHydratedHtml(): string {
    const clone = document.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelector('#agentlens-ghost-styles')?.remove();
    clone.querySelectorAll('.agentlens-ghost-badge').forEach((el) => el.remove());
    clone
      .querySelectorAll('.agentlens-ghost-highlight')
      .forEach((el) => el.classList.remove('agentlens-ghost-highlight'));
    return clone.outerHTML;
  }

  function scrapeLiveFacts() {
    const title = document.title || '';
    const h1 = document.querySelector('h1')?.textContent?.trim() || title;
    const metaDesc =
      document.querySelector('meta[name="description"]')?.getAttribute('content') || '';

    // Extract prices including thousands commas
    const priceMatches: string[] = [];
    const text = document.body?.innerText || '';
    const prices = text.match(/(?:[$₹€£]\s*\d[\d,]*(?:\.\d{1,2})?)/g) || [];
    for (const p of prices) {
      if (!priceMatches.includes(p)) priceMatches.push(p);
    }

    // Detect platform
    let platform = 'Static HTML';
    if (
      document.getElementById('__NEXT_DATA__') ||
      document.querySelector('script[src*="_next"]')
    ) {
      platform = 'Next.js';
    } else if (
      (window as unknown as { Shopify?: unknown }).Shopify ||
      document.querySelector('link[href*="cdn.shopify.com"]')
    ) {
      platform = 'Shopify';
    } else if (
      document.querySelector('meta[name="generator"][content*="WordPress"]') ||
      document.querySelector('link[href*="wp-content"]')
    ) {
      platform = 'WordPress';
    } else if (document.querySelector('astro-island') || document.querySelector('html[data-astro]')) {
      platform = 'Astro';
    }

    return {
      title,
      h1,
      metaDesc,
      prices: priceMatches.slice(0, 5),
      platform,
      url: window.location.href,
    };
  }

  // Chrome message listener — verify extension sender identity
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) {
      return false;
    }
    if (!message || typeof message !== 'object') {
      return false;
    }

    if (message.type === 'GET_DOM') {
      sendResponse({
        html: getCleanHydratedHtml(),
        url: window.location.href,
      });
      return true;
    }

    if (message.type === 'HIGHLIGHT_GHOSTS') {
      highlightGhosts(Array.isArray(message.ghosts) ? message.ghosts : []);
      sendResponse({ success: true, count: highlightedElements.length });
      return true;
    }

    if (message.type === 'CLEAR_GHOSTS') {
      clearHighlights();
      sendResponse({ success: true });
      return true;
    }

    if (message.type === 'SCRAPE_PAGE_FACTS') {
      sendResponse(scrapeLiveFacts());
      return true;
    }

    return false;
  });
}
