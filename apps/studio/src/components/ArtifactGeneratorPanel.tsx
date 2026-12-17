import React, { useState } from 'react';
import { Check, Copy, Download, FileCode2, FileJson, FileText } from 'lucide-react';
import type { SynthesizedArtifacts } from '../engine/studioAudit.js';

export interface ArtifactGeneratorPanelProps {
  artifacts: SynthesizedArtifacts;
}

type ArtifactTab = 'facts' | 'llms' | 'jsonld';

export const ArtifactGeneratorPanel: React.FC<ArtifactGeneratorPanelProps> = ({
  artifacts,
}) => {
  const [activeTab, setActiveTab] = useState<ArtifactTab>('llms');
  const [copiedTab, setCopiedTab] = useState<ArtifactTab | null>(null);
  const [copyError, setCopyError] = useState(false);

  const tabMeta: Record<
    ArtifactTab,
    { label: string; filename: string; mime: string; content: string; icon: React.ReactNode }
  > = {
    llms: {
      label: 'public/llms.txt',
      filename: 'llms.txt',
      mime: 'text/plain;charset=utf-8',
      content: artifacts.llmsTxt,
      icon: <FileText className="w-3.5 h-3.5" />,
    },
    facts: {
      label: 'facts.config.json',
      filename: 'facts.config.json',
      mime: 'application/json;charset=utf-8',
      content: artifacts.factsConfigJson,
      icon: <FileJson className="w-3.5 h-3.5" />,
    },
    jsonld: {
      label: 'JSON-LD @graph',
      filename: 'agentlens-jsonld.json',
      mime: 'application/ld+json;charset=utf-8',
      content: artifacts.jsonLdJson,
      icon: <FileCode2 className="w-3.5 h-3.5" />,
    },
  };

  const current = tabMeta[activeTab];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(current.content);
      setCopyError(false);
      setCopiedTab(activeTab);
      setTimeout(() => setCopiedTab(null), 1800);
    } catch {
      setCopiedTab(null);
      setCopyError(true);
      setTimeout(() => setCopyError(false), 2200);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([current.content], { type: current.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = current.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            1-Click Machine Artifact Generator
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Drop verified negative boundaries and canonical entity graphs directly into your project.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition"
          >
            {copiedTab === activeTab ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                Copied!
              </>
            ) : copyError ? (
              <span className="text-amber-300">Clipboard blocked</span>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
          >
            <Download className="w-3.5 h-3.5" />
            Download {current.filename}
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {(Object.keys(tabMeta) as ArtifactTab[]).map((key) => {
          const t = tabMeta[key];
          const isActive = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                isActive
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40'
                  : 'bg-slate-950/60 text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      <pre className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 text-xs font-mono text-emerald-100/90 max-h-72 overflow-auto leading-relaxed">
        {current.content}
      </pre>
    </div>
  );
};
