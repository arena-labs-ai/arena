import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { ApiPrefix } from '../contract.js';

// When WEB_DIST_PATH is set, the API also serves the built SPA bundle from it.
// Anything that didn't match a real file (e.g. /dashboard, /labs/123) returns
// index.html so React Router can take over.
export const registerStaticSpa = (app: FastifyInstance, webDistPath: string): void => {
  void app.register(fastifyStatic, {
    root: webDistPath,
    prefix: '/',
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith(ApiPrefix) || request.url === '/healthz') {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.sendFile('index.html');
  });
};
