import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Check,
  Copy,
  Filter,
  GitPullRequest,
  Globe,
  Play,
  Search,
  Trophy,
} from 'lucide-react';
import {
  FAILURE_TAG_LABELS,
  filterAndSortLeaderboard,
  getGeoBenchmarkSnapshot,
  type BenchmarkEntry,
  type BenchmarkSortKey,
} from '../engine/leaderboard.js';

export interface GeoLeaderboardViewProps {
  onInspectDomain: (url: string) => void;
}

const FAILURE_PILL_TONES: Record<string, string> = {
  'csr-shell': 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  'suspense-trap': 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  'robots-blocked': 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  'no-jsonld': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'jsonld-parity': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'no-wikidata': 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  'puffery-noise': 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  'no-ncs': 'bg-slate-800 text-slate-300 border-slate-700',
  'no-webmcp': 'bg-slate-800 text-slate-400 border-slate-700/80',
};

function scoreBadgeTone(score: number): string {
  if (score >= 80) return 'text-emerald-400';
  if (score >= 60) return 'text-amber-400';
  return 'text-rose-400';
}

export const GeoLeaderboardView: React.FC<GeoLeaderboardViewProps> = ({
  onInspectDomain,
}) => {
  const snapshot = useMemo(() => getGeoBenchmarkSnapshot(), []);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [failureTag, setFailureTag] = useState('all');
  const [sortBy, setSortBy] = useState<BenchmarkSortKey>('rank');
  const [copiedCli, setCopiedCli] = useState(false);

  const categories = useMemo(
    () => ['All', ...snapshot.stats.categoryBreakdown.map((c) => c.category)],
    [snapshot]
  );

  const visibleEntries = useMemo(
    () =>
      filterAndSortLeaderboard(snapshot.entries, {
        query,
        category,
        failureTag,
        sortBy,
      }),
    [snapshot.entries, query, category, failureTag, sortBy]
  );

  const cliSnippet = 'node benchmarks/run-geo-benchmark.mjs --render --concurrency 4';

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliSnippet);
      setCopiedCli(true);
      setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      // ignore non-HTTPS clipboard denial
    }
  };

  const auditedDate = snapshot.generatedAt.split('T')[0] || snapshot.generatedAt;

  return (
    <div className="space-y-6" data-testid="geo-leaderboard-view">
      {/* Hero Banner */}
      <section className="bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/35 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 rounded-full">
              <Trophy className="w-3.5 h-3.5" />
              GEO 1000 Global Benchmark Index
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              How AI Search Crawlers See Top Software &amp; Retail Sites
            </h1>
            <p className="text-sm text-slate-400 max-w-3xl">
              Live Dual-DOM headless Chromium + raw HTTP audit telemetry across{' '}
              <strong className="text-slate-200">{snapshot.stats.auditedCount}</strong> public domains
              (expanding toward <strong className="text-slate-200">{snapshot.stats.catalogTarget}</strong>).
              Updated <code className="text-emerald-300">{auditedDate}</code> with zero paid LLMs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyCli()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-950/90 hover:bg-slate-800 border border-slate-700 text-slate-200 transition"
            >
              {copiedCli ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copied Benchmark CLI
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-emerald-400" />
                  Reproduce Locally
                </>
              )}
            </button>

            <a
              href="https://github.com/Buildingcoolstuff/agentlens/blob/main/benchmarks/domains.json"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
            >
              <GitPullRequest className="w-3.5 h-3.5" />
              Submit Domain PR
            </a>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-slate-950/75 border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400">Audited Live Domains</div>
            <div className="text-2xl font-extrabold text-white mt-1">
              {snapshot.stats.auditedCount}
              <span className="text-xs font-normal text-slate-500 ml-1.5">
                / {snapshot.stats.catalogTarget} target
              </span>
            </div>
            <div className="text-[11px] text-emerald-400 mt-1">
              {snapshot.stats.dualDomCount} Dual-DOM Chromium rendered
            </div>
          </div>

          <div className="bg-slate-950/75 border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400">Ecosystem Median S_fetch</div>
            <div className="text-2xl font-extrabold text-emerald-400 mt-1">
              {snapshot.stats.medianSFetch}
              <span className="text-xs font-normal text-slate-500 ml-1">/ 100</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Browser Median S_render: {snapshot.stats.medianSRender}/100
            </div>
          </div>

          <div className="bg-slate-950/75 border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400">Average Blindness Gap</div>
            <div className="text-2xl font-extrabold text-amber-400 mt-1">
              {snapshot.stats.averageBlindnessGap} pts
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Up to 42 pts lost to client-only hydration
            </div>
          </div>

          <div className="bg-slate-950/75 border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400">Most Common Failure</div>
            <div className="text-lg font-extrabold text-rose-400 mt-1 truncate">
              {snapshot.stats.failureBreakdown[0]?.label ?? 'Missing NCS Bounds'}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              {snapshot.stats.failureBreakdown[0]?.pct ?? 100}% lack explicit machine boundaries
            </div>
          </div>
        </div>
      </section>

      {/* Failure Mode Breakdown Strip */}
      <section className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <BarChart3 className="w-4 h-4 text-emerald-400" />
            Systemic Failure Modes Across Indexed Sites (Click to Filter)
          </div>
          {failureTag !== 'all' && (
            <button
              type="button"
              onClick={() => setFailureTag('all')}
              className="text-xs text-emerald-400 hover:text-emerald-300 font-medium"
            >
              Clear Filter
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {snapshot.stats.failureBreakdown.map((item) => {
            const active = failureTag === item.tag;
            return (
              <button
                key={item.tag}
                type="button"
                onClick={() => setFailureTag(active ? 'all' : item.tag)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
                  active
                    ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span>{item.label}</span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                  {item.pct}% ({item.count})
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Controls: Search, Category Pills, Sort */}
      <section className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search domains or brands (e.g. stripe.com, perplexity.ai, supabase)"
              aria-label="Search leaderboard"
              className="w-full pl-9 pr-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-400 shrink-0">
              <Filter className="w-3.5 h-3.5" />
              Sort:
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as BenchmarkSortKey)}
              aria-label="Sort leaderboard"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              <option value="rank">GEO Rank (#1 &rarr; N)</option>
              <option value="blindnessGap">Largest Blindness Gap (ΔS)</option>
              <option value="sFetch">Highest S_fetch (Bot View)</option>
              <option value="sRender">Highest S_render (Browser View)</option>
              <option value="domain">Domain (A–Z)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                category === cat
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
          <span className="ml-auto text-xs text-slate-400 font-mono">
            Showing {visibleEntries.length} of {snapshot.stats.auditedCount}
          </span>
        </div>
      </section>

      {/* Ranked Leaderboard Table */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">Rank</th>
                <th className="py-3 px-4">Brand &amp; Domain</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4 text-right">S_fetch</th>
                <th className="py-3 px-4 text-right">S_render</th>
                <th className="py-3 px-4 text-right">Gap (ΔS)</th>
                <th className="py-3 px-4">Failure Modes</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 text-xs">
              {visibleEntries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    No indexed domains match your current filters.
                  </td>
                </tr>
              ) : (
                visibleEntries.map((entry: BenchmarkEntry) => (
                  <tr
                    key={entry.domain}
                    className="hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono font-bold text-slate-300">
                      <span
                        className={`inline-flex items-center justify-center min-w-[28px] px-1.5 py-0.5 rounded-md text-[11px] ${
                          entry.rank === 1
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            : entry.rank <= 5
                              ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                              : 'bg-slate-800/80 text-slate-400'
                        }`}
                      >
                        #{entry.rank}
                      </span>
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <Globe className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <div>
                          <div className="font-semibold text-slate-100">{entry.name}</div>
                          <a
                            href={entry.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] font-mono text-slate-400 hover:text-emerald-300 inline-flex items-center gap-0.5"
                          >
                            {entry.domain}
                            <ArrowUpRight className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-[11px]">
                        {entry.category}
                      </span>
                    </td>

                    <td className={`py-3 px-4 text-right font-mono font-bold ${scoreBadgeTone(entry.sFetch)}`}>
                      {entry.sFetch}/100
                    </td>

                    <td className="py-3 px-4 text-right font-mono text-sky-300">
                      {entry.sRender}/100
                    </td>

                    <td className="py-3 px-4 text-right font-mono">
                      {entry.blindnessGap > 10 ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-semibold">
                          <AlertTriangle className="w-3 h-3" />
                          {entry.blindnessGap} pts
                        </span>
                      ) : entry.blindnessGap > 0 ? (
                        <span className="text-amber-300 font-semibold">
                          {entry.blindnessGap} pts
                        </span>
                      ) : (
                        <span className="text-slate-500">0 pts</span>
                      )}
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex flex-wrap gap-1 max-w-xs">
                        {entry.failureTags
                          .filter((t) => t !== 'no-webmcp')
                          .slice(0, 4)
                          .map((tag) => (
                            <span
                              key={tag}
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                                FAILURE_PILL_TONES[tag] ?? 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {FAILURE_TAG_LABELS[tag] ?? tag}
                            </span>
                          ))}
                      </div>
                    </td>

                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectDomain(entry.url)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/30 transition"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Live Audit
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
