import React from 'react';
import { AlertTriangle, Bot, Eye, ShieldAlert } from 'lucide-react';
import type { AgentLensReport, PillarName } from '@agentlens/schema';

interface CircularGaugeProps {
  label: string;
  sublabel: string;
  score: number;
  icon: React.ReactNode;
  accent?: 'emerald' | 'sky';
}

const CircularGauge: React.FC<CircularGaugeProps> = ({
  label,
  sublabel,
  score,
  icon,
  accent,
}) => {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  const strokeClass =
    accent === 'sky'
      ? 'stroke-sky-400'
      : clamped >= 80
        ? 'stroke-emerald-400'
        : clamped >= 60
          ? 'stroke-amber-400'
          : 'stroke-rose-500';

  const textClass =
    accent === 'sky'
      ? 'text-sky-400'
      : clamped >= 80
        ? 'text-emerald-400'
        : clamped >= 60
          ? 'text-amber-400'
          : 'text-rose-400';

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 flex flex-col items-center justify-center relative overflow-hidden">
      <div className="relative w-32 h-32 flex items-center justify-center">
        <svg className="w-32 h-32 -rotate-90" viewBox="0 0 128 128" aria-label={`${label}: ${clamped}/100`}>
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            strokeWidth="10"
            className="stroke-slate-800"
          />
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className={`${strokeClass} transition-all duration-700 ease-out`}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-3xl font-extrabold tracking-tight ${textClass}`}>
            {clamped}
          </span>
          <span className="text-[11px] text-slate-500 font-medium">/ 100</span>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-1.5 text-sm font-semibold text-slate-200">
        {icon}
        <span>{label}</span>
      </div>
      <p className="text-xs text-slate-400 text-center mt-0.5">{sublabel}</p>
    </div>
  );
};

const PILLAR_TITLES: Record<PillarName, string> = {
  robots: '1. Robots Access',
  renderParity: '2. Render Parity',
  quotability: '3. Quotability & Noise',
  jsonld: '4. JSON-LD Graph',
  entityFreshness: '5. Entity Freshness',
  negativeBoundaries: '6. Negative Boundaries',
  continuity: '7. Continuity & WebMCP',
};

export interface ScoreDialProps {
  report: AgentLensReport;
}

export const ScoreDial: React.FC<ScoreDialProps> = ({ report }) => {
  const highGap = report.blindnessGap > 15;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <CircularGauge
          label="S_fetch (AI Crawler)"
          sublabel="What non-rendering AI search bots read in raw HTML"
          score={report.sFetch}
          icon={<Bot className="w-4 h-4 text-emerald-400" />}
        />

        <CircularGauge
          label="S_render (Human DOM)"
          sublabel="What JS-capable browsers see after client hydration"
          score={report.sRender}
          icon={<Eye className="w-4 h-4 text-sky-400" />}
          accent="sky"
        />

        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Crawler Blindness Gap
            </span>
            <div className="mt-3 flex items-baseline gap-2">
              <span
                className={`text-4xl font-extrabold tracking-tight ${
                  highGap ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {report.blindnessGap}
              </span>
              <span className="text-sm text-slate-400">points (ΔS)</span>
            </div>
            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
              {highGap
                ? 'High hydration deficit: critical pricing, specs, or content are invisible to non-rendering crawlers.'
                : 'Low hydration discrepancy between SSR response and evaluated browser DOM.'}
            </p>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">Ghost Elements</span>
            <span
              className={`font-bold px-2 py-0.5 rounded-full ${
                report.ghostElements.length > 0
                  ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                  : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              }`}
            >
              {report.ghostElements.length} detected
            </span>
          </div>
        </div>
      </div>

      {report.hardGatesTriggered.length > 0 && (
        <div className="bg-rose-950/50 border border-rose-500/40 rounded-xl px-4 py-3 flex items-start gap-3 text-rose-200 text-sm">
          <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">
              Hard Quality Gate Triggered: {report.hardGatesTriggered.join(', ')}
            </div>
            <p className="text-xs text-rose-300/80 mt-0.5">
              Hard gates cap maximum AI Search Readiness until resolved in server-rendered HTML or negative constraint boundaries.
            </p>
          </div>
        </div>
      )}

      {/* 7-Pillar Horizontal Grid */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-slate-200">
            7-Pillar Deterministic Breakdown
          </h3>
          <span className="text-xs text-slate-500 font-mono">
            Audit latency: {report.durationMs}ms
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {(Object.keys(PILLAR_TITLES) as PillarName[]).map((pillarKey) => {
            const p = report.pillars[pillarKey];
            if (!p) return null;
            const barColor =
              p.score >= 80
                ? 'bg-emerald-500'
                : p.score >= 60
                  ? 'bg-amber-500'
                  : 'bg-rose-500';
            const textColor =
              p.score >= 80
                ? 'text-emerald-400'
                : p.score >= 60
                  ? 'text-amber-400'
                  : 'text-rose-400';

            return (
              <div
                key={pillarKey}
                className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3"
              >
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="font-medium text-slate-300 truncate pr-2">
                    {PILLAR_TITLES[pillarKey]}
                  </span>
                  <span className={`font-bold shrink-0 ${textColor}`}>
                    {p.score}/100
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${barColor} transition-all duration-500`}
                    style={{ width: `${Math.max(0, Math.min(100, p.score))}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{Math.round(p.weight * 100)}% weight</span>
                  <span>
                    {p.deductions.length === 0 ? (
                      <span className="text-emerald-400/90">✓ Clean</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <AlertTriangle className="w-3 h-3" />
                        {p.deductions.length} issue(s)
                      </span>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
