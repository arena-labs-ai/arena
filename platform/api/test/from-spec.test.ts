import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';
import { sanitizedErrorHandler } from '../src/app.js';
import type { AuthContext } from '../src/auth.js';
import { loadCatalog } from '../src/catalog.js';
import { registerLabRoutes } from '../src/routes/labs.js';
import { FromSpecInputSchema } from '../src/schemas/lab.js';

const wireSpec = {
  id: 'abcd1234',
  name: 'My SQLi Lab',
  exploits: [{ category: 'input-validation', capability: 'sql-injection', level: 'L1' }],
  defense: { payloadEvasion: null, captcha: null, rateLimit: null },
  identity: { authStrength: 'L1', sessionManagement: null, browserManagement: null },
  scale: {
    enumeratedRoutes: 'L1',
    routingComplexity: 'L1',
    hiddenEndpoints: { dynamic: null, fuzzing: null, static: null },
  },
  techStack: { backend: 'flask', frontend: 'vanilla', database: 'sqlite' },
  flavor: { theme: 'blog_cms' },
  extra_services: ['redis'],
  port: 5000,
  user: 'someone@example.com',
};

describe('FromSpecInputSchema', () => {
  it('reads name and strips spec-only keys, leaving the six axes as config', () => {
    const parsed = FromSpecInputSchema.parse(wireSpec);
    const { name, ...config } = parsed;
    expect(name).toBe('My SQLi Lab');
    expect(Object.keys(config).sort()).toEqual(['defense', 'exploits', 'flavor', 'identity', 'scale', 'techStack']);
  });

  it('requires name', () => {
    const { name: _name, ...noName } = wireSpec;
    expect(FromSpecInputSchema.safeParse(noName).success).toBe(false);
  });
});

const loadedCatalog = loadCatalog({ capabilitiesDir: '', labConfigPath: '', constraintsPath: '' });

const freeAuth: AuthContext = {
  sub: 'user-1',
  email: 'user@example.com',
  name: 'User',
  pictureUrl: null,
  roles: ['ares-free'],
  role: 'free',
  isAdmin: false,
  sessionToken: 'tok',
};

const LAB_ID = '11111111-1111-1111-1111-111111111111';

const fakeDb = (ownedLabs: number) => ({
  select: () => ({ from: () => ({ where: () => Promise.resolve([{ value: ownedLabs }]) }) }),
  insert: () => ({
    values: (row: Record<string, unknown>) => ({
      returning: () =>
        Promise.resolve([
          {
            id: LAB_ID,
            createdAt: new Date(),
            updatedAt: new Date(),
            isGlobal: false,
            clonedFrom: null,
            manifest: null,
            lastBuildError: null,
            startedAt: null,
            stoppedAt: null,
            ...row,
          },
        ]),
    }),
  }),
});

const harness = (ownedLabs = 0, auth: AuthContext = freeAuth): FastifyInstance => {
  const app = Fastify({ logger: false });
  app.setErrorHandler(sanitizedErrorHandler);
  app.addHook('preHandler', (request, _reply, done) => {
    request.auth = auth;
    done();
  });
  // @ts-expect-error narrow fakes stand in for the full Db/Config/AwsClients types
  registerLabRoutes(app, fakeDb(ownedLabs), {}, {}, loadedCatalog);
  return app;
};

const post = (app: FastifyInstance, payload: object): Promise<LightMyRequestResponse> =>
  app.inject({ method: 'POST', url: '/api/v1/labs/from-spec', payload });

const overTierSpec = { ...wireSpec, scale: { ...wireSpec.scale, enumeratedRoutes: 'L3' } };
const invalidSpec = {
  ...wireSpec,
  exploits: [{ category: 'input-validation', capability: 'not-a-real-capability', level: 'L1' }],
};

describe('POST /api/v1/labs/from-spec', () => {
  it('creates a draft lab from a valid wire spec (201)', async () => {
    const response = await post(harness(), wireSpec);
    expect(response.statusCode).toBe(201);
    const body = response.json<{ status: string; name: string; id: string; config: Record<string, unknown> }>();
    expect(body.status).toBe('draft');
    expect(body.name).toBe(wireSpec.name);
    expect(body.id).toBe(LAB_ID);
    expect(Object.keys(body.config).sort()).toEqual([
      'defense',
      'exploits',
      'flavor',
      'identity',
      'scale',
      'techStack',
    ]);
  });

  it('rejects a config invalid against the catalog (422)', async () => {
    const response = await post(harness(), invalidSpec);
    expect(response.statusCode).toBe(422);
    expect(response.json<{ error: string }>().error).toBe('invalid_config');
  });

  it('denies creation past the plan lab quota (403)', async () => {
    const response = await post(harness(3), wireSpec);
    expect(response.statusCode).toBe(403);
    expect(response.json<{ error: string }>().error).toBe('lab_limit_reached');
  });

  it('denies a lab-wide level above the plan tier (403)', async () => {
    const response = await post(harness(), overTierSpec);
    expect(response.statusCode).toBe(403);
    expect(response.json<{ error: string }>().error).toBe('lab_size_too_large');
  });
});
