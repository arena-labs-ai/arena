import { oidcSpa } from 'oidc-spa/react-spa';
import { z } from 'zod';
import { demoMode, oidcClientId, oidcIssuer } from './env.js';

const DecodedIdTokenSchema = z.object({
  sub: z.string().min(1),
  email: z.email(),
  name: z.string().min(1).optional(),
  preferred_username: z.string().optional(),
  picture: z.url().optional(),
  realm_access: z.object({ roles: z.array(z.string()) }).optional(),
});

export type DecodedIdToken = z.infer<typeof DecodedIdTokenSchema>;

export const ARENA_ADMIN_ROLE = 'ares-admin';
export const ARENA_PREMIUM_ROLE = 'ares-premium';
export const ARENA_FREE_ROLE = 'ares-free';

export const { bootstrapOidc, useOidc, getOidc, withLoginEnforced, OidcInitializationGate } = oidcSpa
  .withExpectedDecodedIdTokenShape({
    decodedIdTokenSchema: DecodedIdTokenSchema,
    decodedIdToken_mock: {
      sub: 'mock-admin',
      email: 'admin@ares.local',
      name: 'Local Admin',
      realm_access: { roles: [ARENA_ADMIN_ROLE, ARENA_FREE_ROLE] },
    },
  })
  .createUtils();

void bootstrapOidc(
  demoMode
    ? {
        implementation: 'mock',
        issuerUri_mock: oidcIssuer,
        clientId_mock: oidcClientId,
        isUserInitiallyLoggedIn: true,
      }
    : {
        implementation: 'real',
        issuerUri: oidcIssuer,
        clientId: oidcClientId,
      },
);

export const isAdmin = (token: DecodedIdToken): boolean =>
  token.realm_access?.roles.includes(ARENA_ADMIN_ROLE) ?? false;
