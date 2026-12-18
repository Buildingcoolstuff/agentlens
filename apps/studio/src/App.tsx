import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Code,
  Github,
  Globe,
  Loader2,
  Play,
  Share2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trophy,
} from 'lucide-react';
import {
  buildPermalinkPath,
  normalizeStudioUrl,
  parsePermalinkTarget,
  runStudioAudit,
  STUDIO_PRESETS,
  type StudioAuditPayload,
  type StudioPreset,
} from './engine/studioAudit.js';
import { isLeaderboardPathname } from './engine/leaderboard.js';
import { ScoreDial } from './components/ScoreDial.js';
import { DualDomDiffView } from './components/DualDomDiffView.js';
import { ArtifactGeneratorPanel } from './components/ArtifactGeneratorPanel.js';
import { BadgeEmbedModal } from './components/BadgeEmbedModal.js';
import { ShareCardModal } from './components/ShareCardModal.js';
import { GeoLeaderboardView } from './components/GeoLeaderboardView.js';

export const App: React.FC = () => {
  const initialPreset = STUDIO_PRESETS[0]!;
  const [activeView, setActiveView] = useState<'auditor' | 'leaderboard'>(() =>
    typeof window !== 'undefined' && isLeaderboardPathname(window.location.pathname)
      ? 'leaderboard'
      : 'auditor'
  );
  const [urlInput, setUrlInput] = useState<string>(initialPreset.targetUrl);
  const [audit, setAudit] = useState<StudioAuditPayload>(() =>
    runStudioAudit({
      targetUrl: initialPreset.targetUrl,
      rawHtml: initialPreset.rawHtml,
      hydratedHtml: initialPreset.hydratedHtml,
      robotsTxt: initialPreset.robotsTxt,
      mode: 'preset',
    })
  );

  const [sandboxOpen, setSandboxOpen] = useState<boolean>(false);
  const [rawHtmlInput, setRawHtmlInput] = useState<string>(initialPreset.rawHtml);
  const [hydratedHtmlInput, setHydratedHtmlInput] = useState<string>(initialPreset.hydratedHtml);
  const [robotsTxtInput, setRobotsTxtInput] = useState<string>(initialPreset.robotsTxt ?? '');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [badgeOpen, setBadgeOpen] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);

  const activeRequestRef = useRef<{ id: number; controller: AbortController } | null>(null);
  const requestSeqRef = useRef<number>(0);

  const executeLiveUrlAudit = async (rawUrl: string, updateHistory = true) => {
    setErrorMsg(null);
    let normalized: string;
    try {
      normalized = normalizeStudioUrl(rawUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid URL');
      return;
    }

    activeRequestRef.current?.controller.abort();
    const requestId = ++requestSeqRef.current;
    const controller = new AbortController();
    activeRequestRef.current = { id: requestId, controller };

    setIsLoading(true);
    try {
      const res = await fetch(`/api/audit?url=${encodeURIComponent(normalized)}`, {
        signal: controller.signal,
      });
      if (requestId !== requestSeqRef.current) return;

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        if (res.ok) {
          setErrorMsg(
            'Edge audit endpoint unreachable in standalone static preview. Paste page HTML directly into Sandbox Mode below for 100% local in-browser scoring.'
          );
          setSandboxOpen(true);
        } else {
          setErrorMsg(`Audit failed with HTTP ${res.status}`);
        }
        return;
      }

      const data = (await res.json()) as StudioAuditPayload & { error?: string };
      if (requestId !== requestSeqRef.current) return;

      if (!res.ok || data.error) {
        setErrorMsg(data.error || `Audit failed with HTTP ${res.status}`);
        return;
      }

      setAudit(data);
      setUrlInput(data.targetUrl);
      setRawHtmlInput(data.rawHtml);
      setHydratedHtmlInput(data.hydratedHtml);
      setRobotsTxtInput('');

      if (updateHistory && typeof window !== 'undefined') {
        const nextPath = buildPermalinkPath(data.targetUrl);
        window.history.pushState(null, '', nextPath);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (requestId !== requestSeqRef.current) return;
      setErrorMsg(
        'Edge audit endpoint unreachable in standalone static preview. Paste page HTML directly into Sandbox Mode below for 100% local in-browser scoring.'
      );
      setSandboxOpen(true);
    } finally {
      if (requestId === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromPath = () => {
      if (isLeaderboardPathname(window.location.pathname)) {
        setActiveView('leaderboard');
        return;
      }
      setActiveView('auditor');
      const permalinkTarget = parsePermalinkTarget(window.location.pathname);
      if (permalinkTarget) {
        setUrlInput(permalinkTarget);
        void executeLiveUrlAudit(permalinkTarget, false);
      }
    };
    syncFromPath();
    window.addEventListener('popstate', syncFromPath);
    return () => {
      window.removeEventListener('popstate', syncFromPath);
      activeRequestRef.current?.controller.abort();
    };
  }, []);

  const openLeaderboardView = () => {
    setActiveView('leaderboard');
    if (typeof window !== 'undefined' && !isLeaderboardPathname(window.location.pathname)) {
      window.history.pushState(null, '', '/leaderboard');
    }
  };

  const openAuditorView = () => {
    setActiveView('auditor');
    if (typeof window !== 'undefined' && isLeaderboardPathname(window.location.pathname)) {
      window.history.pushState(null, '', '/');
    }
  };

  const handleInspectFromLeaderboard = (url: string) => {
    setActiveView('auditor');
    setUrlInput(url);
    void executeLiveUrlAudit(url, true);
  };

  const handleLoadPreset = (preset: StudioPreset) => {
    requestSeqRef.current += 1;
    activeRequestRef.current?.controller.abort();
    setIsLoading(false);
    setErrorMsg(null);
    setUrlInput(preset.targetUrl);
    setRawHtmlInput(preset.rawHtml);
    setHydratedHtmlInput(preset.hydratedHtml);
    setRobotsTxtInput(preset.robotsTxt ?? '');
    const result = runStudioAudit({
      targetUrl: preset.targetUrl,
      rawHtml: preset.rawHtml,
      hydratedHtml: preset.hydratedHtml,
      robotsTxt: preset.robotsTxt,
      mode: 'preset',
    });
    setAudit(result);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
    }
  };

  const handleRunSandbox = (e: React.FormEvent) => {
    e.preventDefault();
    requestSeqRef.current += 1;
    activeRequestRef.current?.controller.abort();
    setIsLoading(false);
    setErrorMsg(null);
    let target = 'https://sandbox.agentlens.dev';
    try {
      if (urlInput.trim()) target = normalizeStudioUrl(urlInput);
    } catch {
      // fallback to sandbox URL
    }

    const result = runStudioAudit({
      targetUrl: target,
      rawHtml: rawHtmlInput,
      hydratedHtml: hydratedHtmlInput,
      robotsTxt: robotsTxtInput || undefined,
      mode: 'sandbox-html',
    });
    setAudit(result);
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeLiveUrlAudit(urlInput, true);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-sm tracking-tight text-slate-100 flex items-center gap-2">
                AgentLens Studio
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  100% Deterministic
                </span>
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                Zero-Cost GEO &amp; AI Crawler Readiness Playground
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap justify-end">
            <nav
              aria-label="Studio Navigation"
              className="inline-flex items-center p-0.5 rounded-xl bg-slate-900 border border-slate-800"
            >
              <button
                type="button"
                onClick={openAuditorView}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
                  activeView === 'auditor'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                URL Auditor
              </button>
              <button
                type="button"
                onClick={openLeaderboardView}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition ${
                  activeView === 'leaderboard'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Trophy className="w-3.5 h-3.5 text-amber-400" />
                GEO 1000 Index
              </button>
            </nav>

            <button
              type="button"
              onClick={() => setBadgeOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 transition"
            >
              <Award className="w-3.5 h-3.5 text-emerald-400" />
              Get Badge
            </button>

            <button
              type="button"
              onClick={() => setShareOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 transition"
            >
              <Share2 className="w-3.5 h-3.5 text-emerald-400" />
              Share Card
            </button>

            <a
              href="https://github.com/Buildingcoolstuff/agentlens"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 transition"
            >
              <Github className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">GitHub</span>
            </a>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        {activeView === 'leaderboard' ? (
          <GeoLeaderboardView onInspectDomain={handleInspectFromLeaderboard} />
        ) : (
          <>
        {/* Hero Input + Presets */}
        <section className="bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/30 border border-slate-800 rounded-2xl p-6 space-y-5 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                Audit Any URL for AI Search Crawlers in 3 Seconds
              </h1>
              <p className="text-sm text-slate-400 mt-1 max-w-2xl">
                Measure <code className="text-emerald-300">S_fetch</code> vs{' '}
                <code className="text-sky-300">S_render</code>, inspect client-only ghost elements, and download schema-valid{' '}
                <code className="text-slate-200">facts.config.json</code> &amp;{' '}
                <code className="text-slate-200">llms.txt</code> locally with zero paid API keys.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSandboxOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-950/80 hover:bg-slate-800 border border-slate-700 text-slate-200 transition self-start"
            >
              <Code className="w-3.5 h-3.5 text-sky-400" />
              {sandboxOpen ? 'Hide Dual-DOM HTML Sandbox' : 'Open Dual-DOM HTML Sandbox'}
            </button>
          </div>

          <form onSubmit={handleFormSubmit} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Globe className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Enter any URL or domain (e.g. github.com, https://stripe.com)"
                aria-label="Target URL"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700/80 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500"
              />
            </div>
            <button
              type="submit"
              disabled={isLoading}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white shadow-lg shadow-emerald-950/50 transition shrink-0"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Auditing...
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  Run Live Audit
                </>
              )}
            </button>
          </form>

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Presets Bar */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs font-medium text-slate-400 inline-flex items-center gap-1 mr-1">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              Try Interactive Scenarios:
            </span>
            {STUDIO_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleLoadPreset(preset)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                  audit.targetUrl === preset.targetUrl && audit.mode === 'preset'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span>{preset.label}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                  {preset.badge}
                </span>
              </button>
            ))}
          </div>

          {/* Interactive Dual-DOM HTML Sandbox */}
          {sandboxOpen && (
            <form
              onSubmit={handleRunSandbox}
              className="mt-4 pt-4 border-t border-slate-800 space-y-3"
            >
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-emerald-300">
                    Raw Initial HTML (`rawHtml` — AI Crawler Stream)
                  </label>
                  <textarea
                    value={rawHtmlInput}
                    onChange={(e) => setRawHtmlInput(e.target.value)}
                    rows={6}
                    className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-sky-300">
                    Hydrated Browser DOM (`hydratedHtml` — Client Render)
                  </label>
                  <textarea
                    value={hydratedHtmlInput}
                    onChange={(e) => setHydratedHtmlInput(e.target.value)}
                    rows={6}
                    className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-400">
                  Runs 100% locally in your browser using deterministic <code>@agentlens/core</code> scoring.
                </span>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white transition"
                >
                  Score Sandbox HTML
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Score Dials & 7-Pillar Breakdown */}
        <ScoreDial report={audit.report} />

        {/* Side-by-Side Dual-DOM Diff */}
        <DualDomDiffView
          rawHtml={audit.rawHtml}
          hydratedHtml={audit.hydratedHtml}
          rawVisibleText={audit.rawVisibleText}
          hydratedVisibleText={audit.hydratedVisibleText}
          ghostElements={audit.report.ghostElements}
          suspenseMarkers={audit.suspenseMarkers}
        />

        {/* Deductions & Actionable Fixes */}
        {audit.report.deductions.length > 0 && (
          <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Actionable Deductions &amp; Exact Fixes ({audit.report.deductions.length})
              </h3>
              <span className="text-xs text-slate-400 font-mono">
                Target: {audit.targetUrl}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {audit.report.deductions.map((ded) => {
                const badgeClass =
                  ded.severity === 'critical'
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : ded.severity === 'high'
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : 'bg-slate-800 text-slate-300 border-slate-700';

                return (
                  <div
                    key={`${ded.ruleId}-${ded.pillar}`}
                    className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${badgeClass}`}>
                        {ded.severity} • -{ded.lostPoints} pts
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {ded.ruleId}
                      </span>
                    </div>
                    <div className="font-semibold text-slate-100 text-sm">
                      {ded.title}
                    </div>
                    <p className="text-slate-400 leading-relaxed">{ded.evidence}</p>
                    <div className="pt-2 border-t border-slate-800/80 text-emerald-300">
                      <strong className="text-emerald-400">Fix:</strong> {ded.exactFix}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 1-Click Artifact Exporter */}
        <ArtifactGeneratorPanel artifacts={audit.artifacts} />
          </>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-800/80 py-6 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              Run headless Chromium Dual-DOM parity in CI:{' '}
              <code className="text-slate-300">npx agentlens audit {audit.targetUrl} --render</code>
            </span>
          </div>
          <span>MIT Open Source • Deterministic GEO Engine ($0.00 / zero paid APIs)</span>
        </div>
      </footer>

      <BadgeEmbedModal
        isOpen={badgeOpen}
        onClose={() => setBadgeOpen(false)}
        audit={audit}
      />

      <ShareCardModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        audit={audit}
      />
    </div>
  );
};

export default App;
