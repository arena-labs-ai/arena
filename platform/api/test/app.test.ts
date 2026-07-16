import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { sanitizedErrorHandler } from '../src/app.js';

const buildTestApp = () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler(sanitizedErrorHandler);
  app.get('/boom', () => {
    throw new Error('internal db connection string leaked');
  });
  app.get('/coded', () => {
    throw Object.assign(new Error('lab is building'), { statusCode: 409 });
  });
  app.get('/zod', () => {
    z.object({ name: z.string() }).parse({});
    return { ok: true };
  });
  app.post('/validated', {
    schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } },
    handler: () => ({ ok: true }),
  });
  return app;
};

describe('sanitizedErrorHandler', () => {
  it('returns a generic 500 without leaking the thrown message', async () => {
    const app = buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal' });
    expect(response.body).not.toContain('connection string');
  });

  it('passes through a thrown error carrying a 4xx statusCode', async () => {
    const app = buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/coded' });
    expect(response.statusCode).toBe(409);
  });

  it('maps a Zod validation error to 400 without leaking field paths', async () => {
    const app = buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/zod' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    expect(response.body).not.toContain('name');
  });

  it('preserves Fastify validation 4xx errors', async () => {
    const app = buildTestApp();
    const response = await app.inject({ method: 'POST', url: '/validated', payload: {} });
    expect(response.statusCode).toBe(400);
  });
});
