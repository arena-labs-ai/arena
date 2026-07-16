import type { FastifyInstance } from 'fastify';
import { ApiPrefix, type Monitoring } from '../contract.js';
import { getMonitoring, type MonitoringDeps } from '../monitoring.js';
import { requireAdmin } from './helpers.js';

const CACHE_TTL_MS = 5000;

export const registerMonitoringRoute = (instance: FastifyInstance, deps: MonitoringDeps): void => {
  let cache: { at: number; value: Monitoring } | null = null;

  instance.get(`${ApiPrefix}/monitoring`, async (request, reply) => {
    const auth = requireAdmin(request, reply);
    if (!auth) return reply;

    const now = Date.now();
    if (!cache || now - cache.at > CACHE_TTL_MS) {
      cache = { at: now, value: await getMonitoring(deps) };
    }
    return cache.value;
  });
};
