import React, { useMemo, useState } from 'react';
import { Bot, Eye, Code2, Download, Check, Copy, AlertTriangle } from 'lucide-react';
import {
  extractDomDiffAnalysis,
  generateNextJsPatch,
  type DiffCodeLine,
  type DiffHighlightKind,
} from '../utils/domDiff.js';

interface DomDiffInspectorProps {
  rawHtml: string;
  hydratedHtml: string;
  targetUrl: string;
}

const REASON_LABELS: Record<DiffHighlightKind, string> = {
  suspense: 'SUSPENSE TRAP',
  price: 'MISSING PRICE',
  heading: 'MISSING HEADING',
  jsonld: 'JSON-LD GAP',
};

const DiffPane: React.FC<{
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  lines: DiffCodeLine[];
  highlightsOnly: boolean;
}> = ({ title, subtitle, icon, lines, highlightsOnly }) => {
  const visibleLines = highlightsOnly ? lines.filter((l) => l.highlighted) : lines;

  return (
    <div className="flex flex-col rounded-xl border border-slate-800 bg-slate-950/90 overflow-hidden min-h-[300px] max-h-[480px]">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/90 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {icon}
          <div>
            <div className="text-xs font-semibold text-slate-100">{title}</div>
            <div className="text-[10px] text-slate-400">{subtitle}</div>
          </div>
        </div>
        <span className="text-[10px] font-mono text-slate-400">
          {lines.filter((l) => l.highlighted).length} flagged
        </span>
      </div>

      <div className="flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
        {visibleLines.length === 0 ? (
          <div className="p-4 text-center text-slate-500 text-xs">
            {highlightsOnly ? 'No flagged blindspots in this view.' : 'No HTML captured yet.'}
          </div>
        ) : (
          visibleLines.map((line) => (
            <div
              key={`${title}-${line.lineNumber}`}
              data-highlighted={line.highlighted ? 'true' : 'false'}
              className={`flex items-start gap-2 px-2 py-0.5 rounded ${
                line.highlighted
                  ? 'bg-rose-500/20 border-l-2 border-rose-500 text-rose-100 shadow-[inset_0_0_12px_rgba(244,63,94,0.25)]'
                  : 'text-slate-300 hover:bg-slate-900/60'
              }`}
            >
              <span className="w-8 shrink-0 text-right text-[10px] text-slate-500 select-none">
                {line.lineNumber}
              </span>
              <span className="flex-1 break-all whitespace-pre-wrap">{line.text}</span>
              {line.reasons.length > 0 && (
                <span className="shrink-0 flex items-center gap-1">
                  {line.reasons.map((r) => (
                    <span
                      key={r}
                      className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-600 text-white"
                    >
                      {REASON_LABELS[r]}
                    </span>
                  ))}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const DomDiffInspector: React.FC<DomDiffInspectorProps> = ({
  rawHtml,
  hydratedHtml,
  targetUrl,
}) => {
  const [highlightsOnly, setHighlightsOnly] = useState(false);
  const [showPatch, setShowPatch] = useState(false);
  const [copiedPatch, setCopiedPatch] = useState(false);
  const [copyError, setCopyError] = useState(false);

  const analysis = useMemo(
    () => extractDomDiffAnalysis(rawHtml, hydratedHtml),
    [rawHtml, hydratedHtml]
  );
  const patchCode = useMemo(
    () => generateNextJsPatch(analysis, targetUrl),
    [analysis, targetUrl]
  );

  const totalFlags =
    analysis.suspenseIds.length +
    analysis.missingPrices.length +
    analysis.missingHeadings.length +
    analysis.missingJsonLdCount;

  const handleExportPatchClick = async () => {
    const nextOpen = !showPatch;
    setShowPatch(nextOpen);
    if (!nextOpen) {
      setCopiedPatch(false);
      setCopyError(false);
      return;
    }

    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(patchCode);
        setCopyError(false);
        setCopiedPatch(true);
        setTimeout(() => setCopiedPatch(false), 2000);
      }
    } catch {
      setCopiedPatch(false);
      setCopyError(true);
      setTimeout(() => setCopyError(false), 2200);
    }
  };

  const handleDownloadPatch = () => {
    const blob = new Blob([patchCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'AgentSsrPatch.tsx';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3" data-testid="dom-diff-inspector">
      {/* Top Diagnostic Banner & Patch Trigger */}
      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold border ${
              analysis.suspenseIds.length > 0
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : 'bg-slate-800 text-slate-300 border-slate-700'
            }`}
          >
            <AlertTriangle className="w-3 h-3 text-rose-400" />
            Suspense Traps (S:/B:): {analysis.suspenseIds.length}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
            Missing Prices: {analysis.missingPrices.length}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
            Missing Headings: {analysis.missingHeadings.length}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
            JSON-LD Gap: {analysis.missingJsonLdCount}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setHighlightsOnly((prev) => !prev)}
            disabled={totalFlags === 0}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
              highlightsOnly
                ? 'bg-rose-600 text-white border-rose-500'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
          >
            {highlightsOnly ? 'Showing Flagged Only' : 'Show Flagged Only'}
          </button>

          <button
            type="button"
            onClick={() => void handleExportPatchClick()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
          >
            {copiedPatch ? <Check className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
            <span>
              {copiedPatch
                ? 'Copied & Exported Patch'
                : copyError
                  ? 'Clipboard blocked'
                  : 'Export Patch'}
            </span>
          </button>
        </div>
      </div>

      {/* Next.js Server Component Patch Preview */}
      {showPatch && (
        <div className="rounded-xl border border-emerald-500/40 bg-slate-950 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-emerald-400">
              Generated Next.js Server Component SSR Patch
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(patchCode);
                    setCopiedPatch(true);
                    setTimeout(() => setCopiedPatch(false), 2000);
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
              <button
                type="button"
                onClick={handleDownloadPatch}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                <Download className="w-3 h-3" />
                Download .tsx
              </button>
            </div>
          </div>
          <pre className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-mono text-emerald-200 overflow-x-auto whitespace-pre-wrap">
            {patchCode}
          </pre>
        </div>
      )}

      {/* Side-by-Side Raw Server HTML vs Live Hydrated DOM */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <DiffPane
          title="Raw Server HTML (AI Bot View)"
          subtitle="What OAI-SearchBot & Claude-SearchBot receive before JS execution"
          icon={<Bot className="w-4 h-4 text-amber-400" />}
          lines={analysis.rawLines}
          highlightsOnly={highlightsOnly}
        />
        <DiffPane
          title="Live Hydrated DOM (Human Browser View)"
          subtitle="Post-hydration Chrome DOM rendered to human visitors"
          icon={<Eye className="w-4 h-4 text-sky-400" />}
          lines={analysis.hydratedLines}
          highlightsOnly={highlightsOnly}
        />
      </div>
    </div>
  );
};
