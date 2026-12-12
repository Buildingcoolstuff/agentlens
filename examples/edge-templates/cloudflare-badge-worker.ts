/**
 * Deployable Cloudflare Worker for `badge.agentlens.dev` (Issue #37)
 *
 * Serves:
 *   GET /score?url=https://mysite.com
 *   GET /api/badge?domain=mysite.com&style=flat&label=GEO+Readiness
 *   GET /api/badge?domain=mysite.com&format=shields
 */
import { createBadgeWorkerHandler } from '@agentlens/runtime/edge';

export default createBadgeWorkerHandler({
  defaultLabel: 'GEO Readiness',
  cacheControl: 'public, max-age=86400, s-maxage=86400',
});
