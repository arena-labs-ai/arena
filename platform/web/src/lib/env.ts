// Runtime defaults so the web image works at any deployed hostname without
// rebuilding. Build-time VITE_* env vars override when explicitly set
// (e.g. local compose, where the SPA on :3000 needs to call Keycloak on :8081).
// `||` (not `??`) so empty-string build args also fall through to runtime —
// the production Dockerfile leaves these unset, so they arrive as "".

const runtimeOrigin = (): string => (typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin);

export const apiBaseUrl: string = import.meta.env.VITE_API_BASE_URL || runtimeOrigin();

export const oidcIssuer: string = import.meta.env.VITE_OIDC_ISSUER || `${runtimeOrigin()}/auth/realms/ares`;

export const oidcClientId: string = import.meta.env.VITE_OIDC_CLIENT_ID || 'ares-web';

export const demoMode: boolean = import.meta.env.VITE_DEMO_MODE === 'true';
