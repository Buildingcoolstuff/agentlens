import type { PagesContext } from './types.js';
import { handleBadgeApiRequest } from './api/badge.js';

/**
 * Route alias matching `https://badge.agentlens.dev/score?url=...` (Issue #37).
 */
export const onRequestGet = async (context: PagesContext): Promise<Response> => {
  return handleBadgeApiRequest(context.request);
};
