/**
 * Tab Messaging & Auto-Injection Helpers (tabMessaging.ts)
 *
 * Implements Issue #19: resolves the inspected/active Chrome tab cleanly across
 * Popup & DevTools contexts and automatically injects `content.js` via
 * `chrome.scripting.executeScript` if an existing tab was open prior to install.
 */

export function isRestrictedBrowserUrl(url?: string): boolean {
  if (!url) return true;
  const trimmed = url.trim().toLowerCase();
  if (
    /^(chrome|chrome-extension|moz-extension|edge|about|devtools|view-source|file|data|blob):/i.test(
      trimmed
    )
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return true;
    }
    return (
      parsed.hostname === 'chromewebstore.google.com' ||
      parsed.hostname === 'chrome.google.com'
    );
  } catch {
    return true;
  }
}

/**
 * Resolves the target tab whether running in a Chrome DevTools Panel
 * (`chrome.devtools.inspectedWindow.tabId`) or Browser Action Popup.
 */
export async function getTargetTab(): Promise<chrome.tabs.Tab | null> {
  try {
    const inspectedTabId =
      typeof chrome !== 'undefined' &&
      chrome.devtools?.inspectedWindow &&
      typeof chrome.devtools.inspectedWindow.tabId === 'number'
        ? chrome.devtools.inspectedWindow.tabId
        : undefined;

    if (inspectedTabId !== undefined && inspectedTabId >= 0) {
      const inspectedTab = await chrome.tabs.get(inspectedTabId);
      if (inspectedTab?.id) {
        return inspectedTab;
      }
    }
  } catch {
    // Fallback to active tab query
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

/**
 * Sends a message to the tab's content script, automatically injecting `content.js`
 * via `chrome.scripting.executeScript` if the receiving end does not yet exist.
 */
export async function sendMessageWithAutoInject<TRes = unknown>(
  tabId: number,
  message: unknown
): Promise<TRes> {
  try {
    return (await chrome.tabs.sendMessage(tabId, message)) as TRes;
  } catch (initialError) {
    if (!chrome.scripting?.executeScript) {
      throw initialError;
    }

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });

    return (await chrome.tabs.sendMessage(tabId, message)) as TRes;
  }
}
