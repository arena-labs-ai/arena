import type { FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from './config.js';
import type { Role } from './contract.js';
import { deriveIsAdmin, deriveRole } from './role-policy.js';

export type AuthContext = {
  sub: string;
  email: string;
  name: string;
  pictureUrl: string | null;
  roles: string[];
  role: Role;
  isAdmin: boolean;
  sessionToken: string;
};

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

const extractRealmRoles = (payload: JWTPayload): string[] => {
  const realmAccess = payload['realm_access'];
  if (typeof realmAccess !== 'object' || realmAccess === null || !('roles' in realmAccess)) {
    return [];
  }
  const roles = realmAccess.roles;
  if (!Array.isArray(roles)) return [];
  return roles.filter((role): role is string => typeof role === 'string');
};

const parseAuthContext = (payload: JWTPayload, token: string): AuthContext | null => {
  const sub = typeof payload.sub === 'string' ? payload.sub : null;
  const email = typeof payload['email'] === 'string' ? payload['email'] : null;
  if (!sub || !email) return null;

  const name =
    typeof payload['name'] === 'string'
      ? payload['name']
      : typeof payload['preferred_username'] === 'string'
        ? payload['preferred_username']
        : email;
  const pictureUrl = typeof payload['picture'] === 'string' ? payload['picture'] : null;
  const roles = extractRealmRoles(payload);
  const role = deriveRole(roles);
  const isAdmin = deriveIsAdmin(roles);

  return {
    sub,
    email,
    name,
    pictureUrl,
    roles,
    role,
    isAdmin,
    sessionToken: token,
  };
};

const isBadTokenError = (err: unknown): err is Error =>
  err instanceof joseErrors.JWTExpired ||
  err instanceof joseErrors.JWTInvalid ||
  err instanceof joseErrors.JWSInvalid ||
  err instanceof joseErrors.JWSSignatureVerificationFailed ||
  err instanceof joseErrors.JWTClaimValidationFailed ||
  err instanceof joseErrors.JWKSNoMatchingKey ||
  err instanceof joseErrors.JOSEAlgNotAllowed ||
  err instanceof joseErrors.JOSENotSupported;

export const resolveJwksUrl = (config: Config): string =>
  config.oidcJwksUrl ?? `${config.oidcIssuer}/protocol/openid-connect/certs`;

export const createAuthHook = (config: Config) => {
  const jwks = createRemoteJWKSet(new URL(resolveJwksUrl(config)));

  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      await reply.code(401).send({ error: 'unauthorized', message: 'Missing bearer token' });
      return;
    }
    const token = header.slice('Bearer '.length);

    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, jwks, {
        issuer: config.oidcIssuer,
        audience: config.oidcAudience,
      });
      payload = verified.payload;
    } catch (err) {
      if (isBadTokenError(err)) {
        request.log.warn({ err: err.message }, 'jwt_verification_failed');
        await reply.code(401).send({ error: 'unauthorized', message: 'Invalid session' });
        return;
      }
      request.log.error({ err }, 'jwt_verification_error');
      await reply.code(503).send({ error: 'auth_unavailable', message: 'Auth provider unreachable' });
      return;
    }

    const auth = parseAuthContext(payload, token);
    if (!auth) {
      await reply.code(401).send({ error: 'unauthorized', message: 'Token missing required claims' });
      return;
    }

    // TODO: drop this check once we trust the Keycloak user_profile
    // validator (and the no-Review-Profile flow) to be the sole gate.
    // Defense-in-depth while the OAuth flow is new.
    if (!config.emailAllowlistPattern.test(auth.email)) {
      request.log.warn({ email: auth.email }, 'email_not_allowed');
      await reply.code(403).send({
        error: 'email_not_allowed',
        message: 'Your email is not on the allowlist.',
        details: { email: auth.email },
      });
      return;
    }

    request.auth = auth;
  };
};
