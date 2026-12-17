import React, { useState } from 'react';
import { Check, Copy, ExternalLink, Share2, X } from 'lucide-react';
import type { StudioAuditPayload } from '../engine/studioAudit.js';
import { generateOpenGraphSvg } from '../engine/studioAudit.js';

export interface ShareCardModalProps {
  isOpen: boolean;
  onClose: () => void;
  audit: StudioAuditPayload;
}

export const ShareCardModal: React.FC<ShareCardModalProps> = ({
  isOpen,
  onClose,
  audit,
}) => {
  const [copiedLink, setCopiedLink] = useState(false);
  const [copyError, setCopyError] = useState(false);

  if (!isOpen) return null;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://agentlens.dev';
  const queryParams = new URLSearchParams({
    sFetch: String(audit.report.sFetch),
    sRender: String(audit.report.sRender),
    gap: String(audit.report.blindnessGap),
    ghosts: String(audit.report.ghostElements.length),
  });
  const shareUrl = `${origin}${audit.permalinkPath}?${queryParams.toString()}`;

  const domain = (() => {
    try {
      return new URL(audit.targetUrl).host;
    } catch {
      return 'example.com';
    }
  })();

  const ogSvg = generateOpenGraphSvg({
    domain,
    sFetch: audit.report.sFetch,
    sRender: audit.report.sRender,
    blindnessGap: audit.report.blindnessGap,
    ghostCount: audit.report.ghostElements.length,
    status: audit.report.status,
  });

  const ogDataUri = `data:image/svg+xml;utf8,${encodeURIComponent(ogSvg)}`;
  const tweetIntent = `https://twitter.com/intent/tweet?text=${encodeURIComponent(
    `Just audited ${domain} on AgentLens GEO Studio: S_fetch ${audit.report.sFetch}/100 vs S_render ${audit.report.sRender}/100 (${audit.report.blindnessGap} pts Blindness Gap). Zero paid LLMs.`
  )}&url=${encodeURIComponent(shareUrl)}`;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyError(false);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setCopiedLink(false);
      setCopyError(true);
      setTimeout(() => setCopyError(false), 2200);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Share Audit Scorecard"
    >
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Share2 className="w-4 h-4 text-emerald-400" />
            Shareable Audit Permalink &amp; OpenGraph Card
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Share Modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
            <img
              src={ogDataUri}
              alt={`AgentLens OpenGraph preview card for ${domain}`}
              className="w-full h-auto block"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-400">
              Permalink URL (includes dynamic OpenGraph meta card)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition shrink-0"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Copied
                  </>
                ) : copyError ? (
                  <>Clipboard blocked</>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Link
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <a
              href={tweetIntent}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition"
            >
              Share on X / Twitter
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
