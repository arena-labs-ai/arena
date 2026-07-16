import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { createAuthHook } from './auth.js';
import type { AwsClients } from './aws.js';
import type { LoadedCatalog } from './catalog.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { PollerHealth } from './poller.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerArenaLabsRoutes } from './routes/arena-labs.js';
import { registerCatalogRoute } from './routes/catalog.js';
import { registerCostSummaryRoute } from './routes/cost-summary.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerLabInstanceRoutes } from './routes/lab-instances.js';
import { registerLabRoutes } from './routes/labs.js';
import { registerMeRoute } from './routes/me.js';
import { registerMonitoringRoute } from './routes/monitoring.js';
import { registerPremiumRequestRoute } from './routes/premium-request.js';
import { registerReportScoreRoutes } from './routes/report-scores.js';
import { registerStaticSpa } from './routes/static-spa.js';
import { registerSystemHealthRoute } from './routes/system-health.js';

// Sanitize unexpected errors: log full detail server-side, return a generic
// 500 to the client. Intentional coded 4xx responses carry a statusCode and
// are passed through unchanged.
export const sanitizedErrorHandler = (
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply => {
  // Route validation uses Zod's `.parse()`, which throws a statusCode-less
  // ZodError. Map it to a 400 without echoing the offending field paths.
  if (error instanceof ZodError) {
    return reply.code(400).send({ error: 'invalid_request' });
  }
  const statusCode = error.statusCode ?? 500;
  if (statusCode >= 500) {
    request.log.error(error);
    return reply.code(500).send({ error: 'internal' });
  }
  return reply.code(statusCode).send(error);
};

const registerAuthenticatedRoutes = (
  app: FastifyInstance,
  config: Config,
  db: Db,
  aws: AwsClients,
  pollerHealth: PollerHealth,
  catalog: LoadedCatalog,
): void => {
  const authHook = createAuthHook(config);
  void app.register((instance, _opts, done) => {
    instance.addHook('preHandler', authHook);
    registerMeRoute(instance);
    registerLabRoutes(instance, db, config, aws, catalog);
    registerLabInstanceRoutes(instance, db, config, aws);
    registerReportScoreRoutes(instance, db, config, aws);
    registerArenaLabsRoutes(instance, db);
    registerAdminRoutes(instance, db);
    registerPremiumRequestRoute(instance, config);
    registerCostSummaryRoute(instance, { db });
    registerSystemHealthRoute(instance, { db, aws, config, pollerHealth });
    registerMonitoringRoute(instance, { db, aws, config, pollerHealth });
    done();
  });
};

export const buildApp = (
  config: Config,
  db: Db,
  aws: AwsClients,
  pollerHealth: PollerHealth,
  catalog: LoadedCatalog,
): FastifyInstance => {
  const app = Fastify({ logger: { level: config.logLevel } });
  app.setErrorHandler(sanitizedErrorHandler);
  registerHealthRoutes(app, db);
  registerCatalogRoute(app, catalog);
  registerAuthenticatedRoutes(app, config, db, aws, pollerHealth, catalog);
  if (config.webDistPath !== undefined) {
    registerStaticSpa(app, config.webDistPath);
  }
  return app;
};
