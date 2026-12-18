import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isSafePublicHostname } from '@agentlens/core';
import {
  computeLeaderboardStats,
  computeMedian,
  extractFailureTags,
  generateLeaderboardMarkdown,
  sortAndRankEntries,
} from '../../../benchmarks/benchmark-core.mjs';

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('GEO 1000 Benchmark Catalog, Ranking Engine & Snapshot Integrity (Issue #42)', () => {
  it('validates benchmarks/domains.json has unique, safe public domains with valid categories', () => {
    const domainsPath = path.join(REPO_ROOT, 'benchmarks/domains.json');
    const catalog = JSON.parse(fs.readFileSync(domainsPath, 'utf8')) as {
      catalogTarget: number;
      domains: Array<{ domain: string; name: string; category: string; url: string }>;
    };

    expect(catalog.catalogTarget).toBe(1000);
    expect(catalog.domains.length).toBeGreaterThanOrEqual(50);

    const seen = new Set<string>();
    for (const item of catalog.domains) {
      expect(item.domain.trim().length).toBeGreaterThan(2);
      expect(item.name.trim().length).toBeGreaterThan(0);
      expect(item.category.trim().length).toBeGreaterThan(0);
      expect(seen.has(item.domain)).toBe(false);
      seen.add(item.domain);

      const parsed = new URL(item.url);
      expect(['http:', 'https:']).toContain(parsed.protocol);
      expect(isSafePublicHostname(parsed.hostname)).toBe(true);
    }
  });

  it('deterministically classifies failure tags, ranks ties, and aggregates stats & markdown', () => {
    expect(
      extractFailureTags([
        'NEXTJS_SUSPENSE_TRAP',
        'NO_JSON_LD',
        'MISSING_WIKIDATA_SAMEAS',
        'MISSING_NEGATIVE_CONSTRAINTS',
      ])
    ).toEqual(['suspense-trap', 'no-jsonld', 'no-wikidata', 'no-ncs']);

    expect(computeMedian([40, 77, 82, 92])).toBe(80);
    expect(computeMedian([40, 82, 92])).toBe(82);

    const ranked = sortAndRankEntries([
      { domain: 'b.example', name: 'B', category: 'Dev', sFetch: 85, sRender: 90, blindnessGap: 5, failureTags: [], dualDomRendered: true },
      { domain: 'a.example', name: 'A', category: 'Dev', sFetch: 85, sRender: 85, blindnessGap: 0, failureTags: ['no-ncs'], dualDomRendered: true },
      { domain: 'top.example', name: 'Top', category: 'SaaS', sFetch: 94, sRender: 94, blindnessGap: 0, failureTags: [], dualDomRendered: true },
    ]);

    expect(ranked.map((e) => `${e.rank}:${e.domain}`)).toEqual([
      '1:top.example',
      '2:a.example',
      '3:b.example',
    ]);

    const stats = computeLeaderboardStats(ranked, [{ domain: 'blocked.example' }], 1000);
    expect(stats.auditedCount).toBe(3);
    expect(stats.skippedCount).toBe(1);
    expect(stats.medianSFetch).toBe(85);
    expect(stats.categoryBreakdown.length).toBe(2);

    const md = generateLeaderboardMarkdown({
      generatedAt: '2026-12-18T00:00:00.000Z',
      stats,
      entries: ranked,
      skippedDomains: [{ domain: 'blocked.example' }],
    });
    expect(md).toContain('AgentLens GEO 1000 Benchmark Index');
    expect(md).toContain('| #1 | **Top** | `top.example` |');
    expect(md).toContain('1 domain(s) returned HTTP bot-protection challenges');
  });

  it('keeps Studio snapshot, benchmark JSON results, and GEO-LEADERBOARD.md synchronized', () => {
    const resultsPath = path.join(REPO_ROOT, 'benchmarks/geo-1000-results.json');
    const studioSnapshotPath = path.join(REPO_ROOT, 'apps/studio/src/data/geo1000Snapshot.json');
    const mdPath = path.join(REPO_ROOT, 'benchmarks/GEO-LEADERBOARD.md');

    expect(fs.existsSync(resultsPath)).toBe(true);
    expect(fs.existsSync(studioSnapshotPath)).toBe(true);
    expect(fs.existsSync(mdPath)).toBe(true);

    const resultsRaw = fs.readFileSync(resultsPath, 'utf8');
    const studioRaw = fs.readFileSync(studioSnapshotPath, 'utf8');
    expect(studioRaw).toBe(resultsRaw);

    const snapshot = JSON.parse(resultsRaw) as {
      stats: { auditedCount: number; dualDomCount: number; medianSFetch: number };
      entries: Array<{ rank: number; domain: string; sFetch: number }>;
    };
    expect(snapshot.stats.auditedCount).toBeGreaterThanOrEqual(50);
    expect(snapshot.stats.dualDomCount).toBe(snapshot.stats.auditedCount);
    expect(snapshot.entries[0]?.rank).toBe(1);

    const md = fs.readFileSync(mdPath, 'utf8');
    expect(md).toContain(snapshot.entries[0]!.domain);
  });
});
