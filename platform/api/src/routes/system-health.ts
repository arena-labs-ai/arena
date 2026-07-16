import type { FastifyInstance } from 'fastify';
import { ApiPrefix, type SystemHealth } from '../contract.js';
import { type HealthCheckDeps, runHealthChecks } from '../system-health.js';
import { requireAdmin } from './helpers.js';

// Admin-only deep health report. Always returns HTTP 200 with the per-component
// status in the body — it's an informational endpoint for ops/dashboards/alerts,
// not a routing probe, so the overall status lives in the payload, not the code.
// Results are cached briefly so frequent polling can't hammer Postgres/S3.
const CACHE_TTL_MS = 5000;

export const registerSystemHealthRoute = (instance: FastifyInstance, deps: HealthCheckDeps): void => {
  let cache: { at: number; value: SystemHealth } | null = null;

  instance.get(`${ApiPrefix}/system-health`, async (request, reply) => {
    const auth = requireAdmin(request, reply);
    if (!auth) return reply;

    const now = Date.now();
    if (!cache || now - cache.at > CACHE_TTL_MS) {
      cache = { at: now, value: await runHealthChecks(deps) };
    }
    return cache.value;
  });
};
