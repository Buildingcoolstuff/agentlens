import React, { useState } from 'react';
import { Bot, Code2, Eye, Ghost, Layers } from 'lucide-react';
import type { GhostElement } from '@agentlens/schema';

export interface DualDomDiffViewProps {
  rawHtml: string;
  hydratedHtml: string;
  rawVisibleText: string;
  hydratedVisibleText: string;
  ghostElements: GhostElement[];
  suspenseMarkers: Array<{ id: string; tag: 'div' | 'template'; snippet: string }>;
}

export const DualDomDiffView: React.FC<DualDomDiffViewProps> = ({
  rawHtml,
  hydratedHtml,
  rawVisibleText,
  hydratedVisibleText,
  ghostElements,
  suspenseMarkers,
}) => {
  const [viewMode, setViewMode] = useState<'visible' | 'source'>('visible');

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            Side-by-Side Dual-DOM Diff Inspector
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Compare raw server HTML parsed by AI crawlers against the client-hydrated browser DOM.
          </p>
        </div>

        <div className="inline-flex rounded-lg bg-slate-950 p-1 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setViewMode('visible')}
            className={`px-3 py-1.5 rounded-md font-medium transition ${
              viewMode === 'visible'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Extracted View &amp; Ghosts
          </button>
          <button
            type="button"
            onClick={() => setViewMode('source')}
            className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1 transition ${
              viewMode === 'source'
                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Raw HTML Markup
          </button>
        </div>
      </div>

      {/* Suspense Traps Alert */}
      {suspenseMarkers.length > 0 && (
        <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-3.5 space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-rose-300">
            Next.js Streaming Suspense Traps Hidden From Bots ({suspenseMarkers.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {suspenseMarkers.map((trap) => (
              <div
                key={trap.id}
                className="bg-slate-950/80 border border-rose-500/30 rounded-lg p-2.5 text-xs"
              >
                <div className="font-mono text-rose-400 font-semibold">
                  &lt;{trap.tag} id=&quot;{trap.id}&quot;&gt;
                </div>
                <div className="text-slate-300 mt-1 truncate">{trap.snippet}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Dual Pane Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Left: Bot View */}
        <div className="border border-slate-800 bg-slate-950/70 rounded-xl overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
              <Bot className="w-3.5 h-3.5" />
              Raw SSR Stream (AI Search Bot View)
            </span>
            <span className="text-[11px] text-slate-400 font-mono">
              {rawVisibleText.split(/\s+/).filter(Boolean).length} words
            </span>
          </div>
          <pre className="p-3.5 text-xs font-mono text-slate-300 whitespace-pre-wrap break-words max-h-64 overflow-y-auto leading-relaxed">
            {viewMode === 'visible'
              ? rawVisibleText || '(Empty raw SSR body — AI bots see 0 visible words)'
              : rawHtml.slice(0, 6000)}
          </pre>
        </div>

        {/* Right: Browser View + Neon Rose Ghost Overlay */}
        <div className="border border-slate-800 bg-slate-950/70 rounded-xl overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300">
              <Eye className="w-3.5 h-3.5" />
              Hydrated Browser DOM (Human View)
            </span>
            <span className="text-[11px] text-slate-400 font-mono">
              {hydratedVisibleText.split(/\s+/).filter(Boolean).length} words
            </span>
          </div>
          <div className="p-3.5 max-h-64 overflow-y-auto space-y-3">
            {viewMode === 'visible' ? (
              <>
                {ghostElements.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-400 flex items-center gap-1.5">
                      <Ghost className="w-3.5 h-3.5" />
                      Highlighted Ghost Elements (Client-Only / Omitted in SSR)
                    </div>
                    {ghostElements.map((ghost, idx) => (
                      <div
                        key={`${ghost.selector}-${idx}`}
                        className="p-2.5 rounded-lg border-2 border-rose-500/70 bg-rose-500/10 shadow-[0_0_15px_rgba(244,63,94,0.18)] text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-mono text-rose-300 font-bold">
                            {ghost.selector}
                          </span>
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-500/25 text-rose-200 border border-rose-500/40">
                            {ghost.category}
                          </span>
                        </div>
                        <div className="text-slate-100 font-medium">
                          &ldquo;{ghost.text}&rdquo;
                        </div>
                        <div className="text-[11px] text-rose-200/80 mt-1">
                          {ghost.reason}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-xs font-mono text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                  {hydratedVisibleText || '(No text content)'}
                </div>
              </>
            ) : (
              <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                {hydratedHtml.slice(0, 6000)}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
