import { createServer, type Server } from 'node:http';
import Fastify, { type FastifyInstance } from 'fastify';
import { exportJWK, generateKeyPair, type KeyLike, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthHook } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import type { Config } from '../src/config.js';

describe('JWT aud verification', () => {
  let jwksServer: Server;
  let privateKey: KeyLike;
  let app: FastifyInstance;
  const issuer = 'https://issuer.test/realms/ares';

  const signToken = (audience: string | undefined) => {
    const jwt = new SignJWT({ email: 'user@example.com' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(issuer)
      .setSubject('user-1')
      .setIssuedAt()
      .setExpirationTime('5m');
    if (audience !== undefined) jwt.setAudience(audience);
    return jwt.sign(privateKey);
  };

  const request = (token: string) =>
    app.inject({ method: 'GET', url: '/whoami', headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
    jwksServer = createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>(resolve => jwksServer.listen(0, '127.0.0.1', resolve));
    const address = jwksServer.address();
    const port = address !== null && typeof address !== 'string' ? address.port : 0;

    // @ts-expect-error narrow fake stands in for the full Config type
    const config: Config = {
      oidcIssuer: issuer,
      oidcJwksUrl: `http://127.0.0.1:${port}/certs`,
      oidcAudience: ['arena-api'],
      emailAllowlistPattern: /.+@example\.com$/,
    };

    app = Fastify({ logger: false });
    app.addHook('preHandler', createAuthHook(config));
    app.get('/whoami', req => ({ email: req.auth?.email }));
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>(resolve => jwksServer.close(() => resolve()));
  });

  it('accepts a token whose aud includes the required audience', async () => {
    const response = await request(await signToken('arena-api'));
    expect(response.statusCode).toBe(200);
    expect(response.json<{ email: string }>().email).toBe('user@example.com');
  });

  it('rejects a token with a foreign audience (401)', async () => {
    const response = await request(await signToken('some-other-api'));
    expect(response.statusCode).toBe(401);
  });

  it('rejects a token with no aud claim (401)', async () => {
    const response = await request(await signToken(undefined));
    expect(response.statusCode).toBe(401);
  });
});

describe('OIDC_AUDIENCE config transform', () => {
  const REQUIRED = { DATABASE_URL: 'postgres://localhost/x', OIDC_ISSUER: 'https://issuer.test/realms/ares' };

  const loadWithAudience = (audience: string | undefined): Config => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, REQUIRED);
      if (audience === undefined) delete process.env.OIDC_AUDIENCE;
      else process.env.OIDC_AUDIENCE = audience;
      return loadConfig();
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  };

  it('defaults to [arena-api] when unset', () => {
    expect(loadWithAudience(undefined).oidcAudience).toEqual(['arena-api']);
  });

  it('comma-splits and trims multiple audiences', () => {
    expect(loadWithAudience('arena-api, other-api').oidcAudience).toEqual(['arena-api', 'other-api']);
  });

  it('refuses to boot on an empty audience', () => {
    expect(() => loadWithAudience('')).toThrow();
  });

  it('refuses to boot on a whitespace/comma-only audience', () => {
    expect(() => loadWithAudience('  ,  ')).toThrow();
  });
});
