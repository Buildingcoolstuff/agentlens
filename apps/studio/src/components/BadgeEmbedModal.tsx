import React, { useState } from 'react';
import { Award, Check, Copy, Download, Shield, X } from 'lucide-react';
import { generateSvgBadge, type BadgeStyle } from '@agentlens/core';
import type { StudioAuditPayload } from '../engine/studioAudit.js';

export interface BadgeEmbedModalProps {
  isOpen: boolean;
  onClose: () => void;
  audit: StudioAuditPayload;
}

export const BadgeEmbedModal: React.FC<BadgeEmbedModalProps> = ({
  isOpen,
  onClose,
  audit,
}) => {
  const [label, setLabel] = useState<string>('GEO Readiness');
  const [style, setStyle] = useState<BadgeStyle>('flat');
  const [metric, setMetric] = useState<'sFetch' | 'sRender'>('sFetch');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!isOpen) return null;

  const domain = (() => {
    try {
      return new URL(audit.targetUrl).host;
    } catch {
      return 'example.com';
    }
  })();

  const safeLabel = label.trim() || 'GEO Readiness';
  const score = metric === 'sRender' ? audit.report.sRender : audit.report.sFetch;
  const svgMarkup = generateSvgBadge(score, { label: safeLabel, style });
  const svgDataUri = `data:image/svg+xml;utf8,${encodeURIComponent(svgMarkup)}`;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://studio.agentlens.dev';
  const queryParams = new URLSearchParams({
    domain,
    label: safeLabel,
    style,
    metric,
  });
  const liveBadgeUrl = `${origin}/api/badge?${queryParams.toString()}`;
  const auditPermalink = `${origin}${audit.permalinkPath}`;

  const safeMdAlt = safeLabel.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  const safeHtmlAlt = safeLabel
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const markdownSnippet = `[![AgentLens ${safeMdAlt}](${liveBadgeUrl})](${auditPermalink})`;
  const htmlSnippet = `<a href="${auditPermalink}" target="_blank" rel="noopener noreferrer">\n  <img src="${liveBadgeUrl}" alt="AgentLens ${safeHtmlAlt}" />\n</a>`;
  const shieldsUrl = `https://img.shields.io/endpoint?url=${encodeURIComponent(`${liveBadgeUrl}&format=shields`)}`;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(`${key}:error`);
      setTimeout(() => setCopiedKey(null), 2200);
    }
  };

  const handleDownloadSvg = () => {
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agentlens-${domain}-badge.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Get Dynamic SVG README Badge"
    >
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Award className="w-4 h-4 text-emerald-400" />
            Get Dynamic SVG README Badge
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Badge Modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Live Retina SVG Preview */}
          <div className="p-6 rounded-xl bg-slate-950 border border-slate-800 flex flex-col items-center justify-center gap-3">
            <img
              src={svgDataUri}
              alt={`AgentLens ${label}: ${score}/100`}
              className="h-auto"
            />
            <span className="text-[11px] text-slate-500">
              Edge cached 24h (<code>max-age=86400</code>) • Thresholds: Green ≥ 80, Yellow 60–79, Red &lt; 60
            </span>
          </div>

          {/* Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-400">Badge Label</label>
              <input
                type="text"
                value={label}
                maxLength={40}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-400">Shields.io Style</label>
              <select
                value={style}
                onChange={(e) => setStyle(e.target.value as BadgeStyle)}
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="flat">flat (Rounded Gloss)</option>
                <option value="flat-square">flat-square</option>
                <option value="for-the-badge">for-the-badge</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-400">Headline Metric</label>
              <select
                value={metric}
                onChange={(e) => setMetric(e.target.value as 'sFetch' | 'sRender')}
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="sFetch">S_fetch (AI Bot View)</option>
                <option value="sRender">S_render (Browser View)</option>
              </select>
            </div>
          </div>

          {/* Markdown Embed */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-medium">Markdown Snippet (GitHub README)</span>
              <button
                type="button"
                onClick={() => void copyText('md', markdownSnippet)}
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-semibold"
              >
                {copiedKey === 'md' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'md' ? 'Copied!' : 'Copy Markdown'}
              </button>
            </div>
            <pre className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto">
              {markdownSnippet}
            </pre>
          </div>

          {/* HTML Embed */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-medium">HTML Snippet (Docs / Landing Footer)</span>
              <button
                type="button"
                onClick={() => void copyText('html', htmlSnippet)}
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-semibold"
              >
                {copiedKey === 'html' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'html' ? 'Copied!' : 'Copy HTML'}
              </button>
            </div>
            <pre className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto">
              {htmlSnippet}
            </pre>
          </div>

          {/* Shields.io JSON Endpoint */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-medium inline-flex items-center gap-1">
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
                Shields.io Custom Endpoint URL
              </span>
              <button
                type="button"
                onClick={() => void copyText('shields', shieldsUrl)}
                className="inline-flex items-center gap-1 text-slate-300 hover:text-white font-semibold"
              >
                {copiedKey === 'shields' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'shields' ? 'Copied!' : 'Copy Shields URL'}
              </button>
            </div>
            <input
              type="text"
              readOnly
              value={shieldsUrl}
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
            >
              <Download className="w-3.5 h-3.5" />
              Download .SVG
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
