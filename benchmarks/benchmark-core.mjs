/**
 * Deterministic GEO 1000 Benchmark Classification, Ranking & Aggregation Engine
 */

export const FAILURE_TAG_META = {
  'suspense-trap': {
    label: 'Suspense Traps',
    ruleIds: ['NEXTJS_SUSPENSE_TRAP', 'NUMERIC_SPECS_OMITTED_IN_SSR'],
  },
  'csr-shell': {
    label: 'CSR Blind Shell',
    ruleIds: ['EMPTY_CSR_SHELL', 'NO_VISIBLE_CONTENT'],
  },
  'no-jsonld': {
    label: 'Missing JSON-LD',
    ruleIds: ['NO_JSON_LD'],
  },
  'jsonld-parity': {
    label: 'JSON-LD Parity Gap',
    ruleIds: ['JSON_LD_VISIBLE_PARITY_MISMATCH', 'CONFLICTING_JSON_LD_ENTITIES'],
  },
  'no-wikidata': {
    label: 'Missing Wikidata',
    ruleIds: ['MISSING_WIKIDATA_SAMEAS'],
  },
  'no-ncs': {
    label: 'Missing NCS Boundaries',
    ruleIds: ['MISSING_NEGATIVE_CONSTRAINTS', 'EXPIRED_NCS_CONSTRAINTS'],
  },
  'robots-blocked': {
    label: 'AI Bots Blocked',
    ruleIds: ['ROBOTS_ALL_SEARCH_BLOCKED', 'ROBOTS_PARTIAL_SEARCH_BLOCKED'],
  },
  'puffery-noise': {
    label: 'Marketing Puffery',
    ruleIds: ['HIGH_MARKETING_PUFFERY_NOISE', 'BARE_PRONOUN_FRAGMENTATION'],
  },
  'no-webmcp': {
    label: 'No Continuity/WebMCP',
    ruleIds: ['MISSING_WEBMCP_OR_CONTINUITY_SCRIPT'],
  },
};

export function extractFailureTags(ruleIds = []) {
  const ruleSet = new Set(ruleIds);
  const tags = [];
  for (const [tag, meta] of Object.entries(FAILURE_TAG_META)) {
    if (meta.ruleIds.some((id) => ruleSet.has(id))) {
      tags.push(tag);
    }
  }
  return tags;
}

export function computeMedian(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/**
 * Ranks entries deterministically by S_fetch (desc), Blindness Gap (asc),
 * S_render (desc), and Domain (asc).
 */
export function sortAndRankEntries(entries) {
  const sorted = [...entries].sort((a, b) => {
    if (b.sFetch !== a.sFetch) return b.sFetch - a.sFetch;
    if (a.blindnessGap !== b.blindnessGap) return a.blindnessGap - b.blindnessGap;
    if (b.sRender !== a.sRender) return b.sRender - a.sRender;
    return a.domain.localeCompare(b.domain);
  });

  return sorted.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));
}

export function computeLeaderboardStats(entries, skippedDomains = [], catalogTarget = 1000) {
  const auditedCount = entries.length;
  const skippedCount = skippedDomains.length;
  const dualDomCount = entries.filter((e) => e.dualDomRendered).length;
  const sFetchList = entries.map((e) => e.sFetch);
  const sRenderList = entries.map((e) => e.sRender);
  const gapList = entries.map((e) => e.blindnessGap);

  const medianSFetch = computeMedian(sFetchList);
  const averageSFetch =
    auditedCount > 0 ? Math.round(sFetchList.reduce((acc, v) => acc + v, 0) / auditedCount) : 0;
  const medianSRender = computeMedian(sRenderList);
  const averageSRender =
    auditedCount > 0 ? Math.round(sRenderList.reduce((acc, v) => acc + v, 0) / auditedCount) : 0;
  const medianBlindnessGap = computeMedian(gapList);
  const averageBlindnessGap =
    auditedCount > 0 ? Math.round(gapList.reduce((acc, v) => acc + v, 0) / auditedCount) : 0;

  const failureBreakdown = Object.entries(FAILURE_TAG_META).map(([tag, meta]) => {
    const count = entries.filter((e) => e.failureTags.includes(tag)).length;
    const pct = auditedCount > 0 ? Math.round((count / auditedCount) * 100) : 0;
    return { tag, label: meta.label, count, pct };
  });

  failureBreakdown.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  const categoryMap = new Map();
  for (const entry of entries) {
    const arr = categoryMap.get(entry.category) ?? [];
    arr.push(entry);
    categoryMap.set(entry.category, arr);
  }

  const categoryBreakdown = Array.from(categoryMap.entries())
    .map(([category, items]) => ({
      category,
      count: items.length,
      medianSFetch: computeMedian(items.map((i) => i.sFetch)),
      averageBlindnessGap: Math.round(
        items.reduce((acc, i) => acc + i.blindnessGap, 0) / items.length
      ),
    }))
    .sort((a, b) => b.medianSFetch - a.medianSFetch || a.category.localeCompare(b.category));

  return {
    catalogTarget,
    auditedCount,
    skippedCount,
    dualDomCount,
    medianSFetch,
    averageSFetch,
    medianSRender,
    averageSRender,
    medianBlindnessGap,
    averageBlindnessGap,
    failureBreakdown,
    categoryBreakdown,
  };
}

export function generateLeaderboardMarkdown(snapshot) {
  const { stats, entries, generatedAt, skippedDomains } = snapshot;
  const lines = [];
  lines.push('# 🏆 AgentLens GEO 1000 Benchmark Index');
  lines.push('');
  lines.push(
    `> Deterministic real-world GEO audit run across **${stats.auditedCount}** live domains (${stats.dualDomCount} Dual-DOM Chromium rendered) toward our **${stats.catalogTarget}** domain catalog target. Zero paid LLMs.`
  );
  lines.push('');
  lines.push(`**Generated:** \`${generatedAt}\``);
  lines.push('');
  lines.push('## 📊 Ecosystem Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| :--- | :---: |');
  lines.push(`| **Audited Live Domains** | \`${stats.auditedCount}\` (${stats.skippedCount} unreachable/blocked) |`);
  lines.push(`| **Median $S_{\\text{fetch}}$ (AI Crawler View)** | \`${stats.medianSFetch}/100\` |`);
  lines.push(`| **Median $S_{\\text{render}}$ (Human Browser View)** | \`${stats.medianSRender}/100\` |`);
  lines.push(`| **Median Blindness Gap ($\\Delta S$)** | \`${stats.medianBlindnessGap} pts\` |`);
  lines.push('');
  lines.push('## 🚨 Top Systemic AI Crawler Blindspots');
  lines.push('');
  lines.push('| Failure Mode | Affected Sites | Share |');
  lines.push('| :--- | :---: | :---: |');
  for (const item of stats.failureBreakdown) {
    lines.push(`| **${item.label}** | ${item.count}/${stats.auditedCount} | ${item.pct}% |`);
  }
  lines.push('');
  lines.push('## 🌐 Ranked Benchmark Leaderboard');
  lines.push('');
  lines.push('| Rank | Brand | Domain | Category | $S_{\\text{fetch}}$ | $S_{\\text{render}}$ | Gap ($\\Delta S$) | Primary Failure Modes |');
  lines.push('| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :--- |');
  for (const e of entries) {
    const failures = e.failureTags.length > 0 ? e.failureTags.join(', ') : 'None';
    lines.push(
      `| #${e.rank} | **${e.name.replace(/\|/g, '\\|')}** | \`${e.domain}\` | ${e.category} | **${e.sFetch}**/100 | ${e.sRender}/100 | ${e.blindnessGap} pts | ${failures} |`
    );
  }
  if (skippedDomains.length > 0) {
    lines.push('');
    lines.push(
      `> Note: ${skippedDomains.length} domain(s) returned HTTP bot-protection challenges or network timeouts during unattended crawling and were excluded from ranking rather than estimated.`
    );
  }
  lines.push('');
  return lines.join('\n');
}
