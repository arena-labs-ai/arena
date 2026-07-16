import type { FastifyInstance } from 'fastify';
import { ApiPrefix } from '../contract.js';
import { type CostSummaryDeps, getCostSummary } from '../cost-summary.js';
import type { CostSummary } from '../schemas/cost-summary.js';
import { requireAdmin } from './helpers.js';

// Admin-only lab generation-cost summary. Always HTTP 200 with the structured
// body — it's an informational endpoint for dashboards/alerts, not a routing
// probe. Cached briefly so frequent polling can't hammer the DB aggregations.
const CACHE_TTL_MS = 5000;

export const registerCostSummaryRoute = (instance: FastifyInstance, deps: CostSummaryDeps): void => {
  let cache: { at: number; value: CostSummary } | null = null;

  instance.get(`${ApiPrefix}/cost-summary`, async (request, reply) => {
    const auth = requireAdmin(request, reply);
    if (!auth) return reply;

    const now = Date.now();
    if (!cache || now - cache.at > CACHE_TTL_MS) {
      cache = { at: now, value: await getCostSummary(deps) };
    }
    return cache.value;
  });
};
