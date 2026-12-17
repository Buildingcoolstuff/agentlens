import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, ExternalLink, ShieldCheck, DownloadCloud, Columns2, LayoutDashboard, AlertTriangle } from 'lucide-react';
import { auditAndScore } from '@agentlens/core';
import type { AgentLensReport } from '@agentlens/schema';
import { DualScoreHeader } from '../components/DualScoreHeader.js';
import { GhostOverlayToggle } from '../components/GhostOverlayToggle.js';
import { DiagnosticAccordion } from '../components/DiagnosticAccordion.js';
import { FixBundleModal } from '../components/FixBundleModal.js';
import { DomDiffInspector } from '../components/DomDiffInspector.js';
import {
  getTargetTab,
  isRestrictedBrowserUrl,
  sendMessageWithAutoInject,
} from '../utils/tabMessaging.js';

interface AppProps {
  isDevToolsPanel?: boolean;
}

export const App: React.FC<AppProps> = ({ isDevToolsPanel = false }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rawFetchWarning, setRawFetchWarning] = useState<string | null>(null);
  const [report, setReport] = useState<AgentLensReport | null>(null);
  const [rawHtml, setRawHtml] = useState<string>('');
  const [hydratedHtml, setHydratedHtml] = useState<string>('');
  const [currentUrl, setCurrentUrl] = useState<string>('');
  const [activeView, setActiveView] = useState<'overview' | 'diff'>(
    isDevToolsPanel ? 'diff' : 'overview'
  );
  const [showFixModal, setShowFixModal] = useState(false);
  const [scrapedData, setScrapedData] = useState<{
    title: string;
    h1: string;
    metaDesc: string;
    prices: string[];
    platform: string;
    url: string;
  } | null>(null);

  const auditSeqRef = useRef(0);

  const runAudit = async () => {
    const seq = ++auditSeqRef.current;
    setLoading(true);
    setError(null);
    setRawFetchWarning(null);

    try {
      // 1. Resolve active or DevTools-inspected tab
      const tab = await getTargetTab();
      if (seq !== auditSeqRef.current) return;
      if (!tab?.id || !tab.url) {
        throw new Error('Unable to access current browser tab.');
      }

      if (isRestrictedBrowserUrl(tab.url)) {
        throw new Error('AgentLens cannot audit internal or restricted browser pages.');
      }

      setCurrentUrl(tab.url);

      // 2. Fetch live hydrated DOM from tab content script (with chrome.scripting auto-inject fallback)
      let capturedHydratedHtml = '';
      try {
        const domRes = await sendMessageWithAutoInject<{ html?: string }>(tab.id, {
          type: 'GET_DOM',
        });
        if (seq !== auditSeqRef.current) return;
        if (domRes?.html) {
          capturedHydratedHtml = domRes.html;
        }
      } catch (injectErr) {
        console.warn('Unable to retrieve hydrated DOM via content script:', injectErr);
      }

      // 3. Request background script to fetch raw non-rendering SSR HTML & robots.txt
      const rawRes = await chrome.runtime.sendMessage({
        type: 'FETCH_RAW_HTML',
        url: tab.url,
      });
      if (seq !== auditSeqRef.current) return;

      let fetchedRawHtml = '';
      if (rawRes?.success && typeof rawRes.html === 'string') {
        fetchedRawHtml = rawRes.html;
      } else {
        if (!capturedHydratedHtml) {
          throw new Error(
            rawRes?.error
              ? `Failed to fetch raw server HTML: ${String(rawRes.error)}`
              : 'Unable to fetch raw server HTML or inspect live DOM.'
          );
        }
        fetchedRawHtml = capturedHydratedHtml;
        setRawFetchWarning(
          `Raw unrendered HTML fetch failed (${rawRes?.error ? String(rawRes.error) : 'request blocked'}). Comparison fell back to live hydrated DOM, so Blindness Gap may be understated.`
        );
      }

      const effectiveHydratedHtml = capturedHydratedHtml || fetchedRawHtml;
      setRawHtml(fetchedRawHtml);
      setHydratedHtml(effectiveHydratedHtml);

      const urlObj = new URL(tab.url);
      const robotsRes = await chrome.runtime.sendMessage({
        type: 'FETCH_ROBOTS',
        url: `${urlObj.origin}/robots.txt`,
      });
      if (seq !== auditSeqRef.current) return;

      const robotsTxt = robotsRes?.success ? robotsRes.robotsTxt : null;

      // 4. Run deterministic 7-pillar audit
      const auditResult = auditAndScore({
        targetUrl: tab.url,
        rawHtml: fetchedRawHtml,
        hydratedHtml: effectiveHydratedHtml,
        robotsTxt,
      });

      setReport(auditResult);

      // 5. Scrape facts for Fix Bundle
      try {
        const scraped = await sendMessageWithAutoInject<{
          title: string;
          h1: string;
          metaDesc: string;
          prices: string[];
          platform: string;
          url: string;
        }>(tab.id, { type: 'SCRAPE_PAGE_FACTS' });
        if (seq !== auditSeqRef.current) return;
        if (scraped) {
          setScrapedData(scraped);
        }
      } catch {
        setScrapedData({
          title: tab.title || '',
          h1: tab.title || '',
          metaDesc: '',
          prices: [],
          platform: 'Static HTML',
          url: tab.url,
        });
      }
    } catch (err: unknown) {
      if (seq !== auditSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      if (seq === auditSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void runAudit();

    const onNavigated = isDevToolsPanel ? () => void runAudit() : null;
    if (onNavigated && typeof chrome !== 'undefined' && chrome.devtools?.network?.onNavigated) {
      chrome.devtools.network.onNavigated.addListener(onNavigated);
    }

    return () => {
      auditSeqRef.current += 1;
      if (onNavigated && typeof chrome !== 'undefined' && chrome.devtools?.network?.onNavigated) {
        chrome.devtools.network.onNavigated.removeListener(onNavigated);
      }
    };
  }, [isDevToolsPanel]);

  return (
    <div
      className={
        isDevToolsPanel
          ? 'p-3.5 pb-6 text-slate-100 h-full overflow-y-auto'
          : 'p-3.5 pb-6 text-slate-100 min-h-screen'
      }
    >
      {/* Top Navbar */}
      <header className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight">AgentLens</h1>
            <span className="text-[10px] text-slate-400">
              {isDevToolsPanel ? 'DevTools Dual-DOM Inspector' : 'GEO & Agentic Web Engine'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowFixModal(true)}
            disabled={!report || !scrapedData}
            className="p-1.5 rounded-md hover:bg-slate-800 text-slate-300 hover:text-emerald-400 transition"
            title="Generate Fix Bundle"
          >
            <DownloadCloud className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void runAudit()}
            className={`p-1.5 rounded-md hover:bg-slate-800 text-slate-300 hover:text-white transition ${
              loading ? 'animate-spin' : ''
            }`}
            title="Re-run Audit"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Target URL Pill */}
      {currentUrl && (
        <div className="flex items-center justify-between px-2.5 py-1.5 rounded-md bg-slate-900/80 border border-slate-800/80 text-[11px] text-slate-400 mb-3">
          <span className="truncate max-w-[320px] md:max-w-xl">{currentUrl}</span>
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-slate-500 hover:text-slate-300 ml-2"
          >
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}

      {/* Raw Fetch Fallback Warning */}
      {rawFetchWarning && !loading && !error && (
        <div className="mb-3 p-2.5 rounded-lg bg-amber-950/50 border border-amber-600/40 text-amber-200 text-[11px] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>{rawFetchWarning}</span>
        </div>
      )}

      {/* View Switcher: Audit Overview vs SSR/Hydrated Diff Inspector */}
      {report && !loading && (
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800 mb-3">
          <button
            type="button"
            onClick={() => setActiveView('overview')}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition ${
              activeView === 'overview'
                ? 'bg-slate-800 text-emerald-400 shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <LayoutDashboard className="w-3.5 h-3.5" />
            <span>Audit Overview</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('diff')}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition ${
              activeView === 'diff'
                ? 'bg-slate-800 text-rose-400 shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            <span>SSR vs Hydrated Diff</span>
          </button>
        </div>
      )}

      {/* Loading State */}
      {loading && (
        <div className="py-12 flex flex-col items-center justify-center space-y-3">
          <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
          <p className="text-xs text-slate-400 font-medium">Running 7-Pillar Deterministic Scorer...</p>
        </div>
      )}

      {/* Error State */}
      {error && !loading && (
        <div className="p-4 rounded-xl bg-rose-950/40 border border-rose-800 text-rose-300 text-xs my-4 space-y-2">
          <strong>Audit Encountered An Issue</strong>
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void runAudit()}
            className="mt-2 px-3 py-1 bg-rose-700 hover:bg-rose-600 text-white rounded text-xs font-medium"
          >
            Retry
          </button>
        </div>
      )}

      {/* Results View */}
      {report && !loading && activeView === 'overview' && (
        <>
          <DualScoreHeader
            sFetch={report.sFetch}
            sRender={report.sRender}
            blindnessGap={report.blindnessGap}
            hardGates={report.hardGatesTriggered}
          />

          <GhostOverlayToggle ghostElements={report.ghostElements} />

          <DiagnosticAccordion pillars={report.pillars} />

          {/* 1-Click Fix Bundle CTA */}
          <div className="mt-4 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setShowFixModal(true)}
              className="w-full py-2.5 px-3 rounded-lg text-xs font-semibold bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-lg shadow-emerald-950/40 flex items-center justify-center gap-2 transition"
            >
              <DownloadCloud className="w-4 h-4" />
              <span>Generate Fix Bundle (1-Click Handoff)</span>
            </button>
          </div>
        </>
      )}

      {report && !loading && activeView === 'diff' && (
        <DomDiffInspector
          rawHtml={rawHtml}
          hydratedHtml={hydratedHtml}
          targetUrl={currentUrl}
        />
      )}

      {/* Fix Bundle Modal */}
      {scrapedData && (
        <FixBundleModal
          isOpen={showFixModal}
          onClose={() => setShowFixModal(false)}
          scrapedData={scrapedData}
        />
      )}
    </div>
  );
};
