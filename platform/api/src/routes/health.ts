import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { ApiPrefix } from '../contract.js';
import type { Db } from '../db.js';

// Bare /healthz kept alongside /api/v1/healthz so the Dockerfile HEALTHCHECK
// (set in W1 to a path-less URL) doesn't need to know about route prefixes.
export const registerHealthRoutes = (app: FastifyInstance, db: Db): void => {
  app.get('/healthz', () => ({ status: 'ok' as const }));
  app.get(`${ApiPrefix}/healthz`, () => ({ status: 'ok' as const }));

  app.get(`${ApiPrefix}/readyz`, async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok' as const };
    } catch (err) {
      app.log.error({ err }, 'readiness_db_check_failed');
      return reply.code(503).send({ status: 'not_ready' as const, reason: 'database_unreachable' });
    }
  });
};
