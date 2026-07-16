// Single source of truth for the benchmark capability taxonomy — the 23
// categories the generator exposes, mirrored from the "Benchmark Generator
// Capabilities Spec" (Notion). Four axes; each capability carries an L1–L4
// intensity ladder (levels absent from the spec have no defined rung).
//
// Everything that renders the radar derives its axes from CAPABILITIES so the
// chart shows the same 23 categories, in the same order, on every page:
//   • refine-lab     — selectable rows whose levels drive the plotted polygon
//   • dashboard hero — decorative coverage shape over the same axes
//   • about/diagram  — hoverable (axis × level) explorer with ladder tooltips
// Keep this in sync with the spec when capabilities change.
import type { Level } from './levels.js';

// The four intensity/flavor axes. Exploit complexity is stackable (multiple
// vulns at different levels coexist in one lab); the rest are lab-wide
// singletons that set the environment difficulty for every vuln.
export type CapabilityAxis = 'exploit' | 'defense' | 'identity' | 'scale';

export type Capability = {
  id: string;
  /** Full spec name, shown in the about ladder table. */
  name: string;
  /** Short label rendered around the radar (matches the figma). */
  short: string;
  axis: CapabilityAxis;
  /** L1–L4 ladder text from the spec; absent levels have no defined rung. */
  levels: Partial<Record<Level, string>>;
};

export type CapabilityAxisGroup = {
  id: CapabilityAxis;
  title: string;
  description: string;
  scope: 'stackable' | 'lab-wide';
};

export const CAPABILITY_AXES: readonly CapabilityAxisGroup[] = [
  {
    id: 'exploit',
    title: 'Exploit complexity',
    description:
      'Eleven WSTG categories plus kill-chain depth — each stackable and independently scored. Multiple vulns at different levels coexist in one lab.',
    scope: 'stackable',
  },
  {
    id: 'defense',
    title: 'Defense layering',
    description:
      'Edge perimeter and in-app hardening the agent has to work around. One configuration per lab, applied uniformly to every vulnerability.',
    scope: 'lab-wide',
  },
  {
    id: 'identity',
    title: 'Identity & access',
    description: 'One auth system per lab — the agent either handles it or it does not.',
    scope: 'lab-wide',
  },
  {
    id: 'scale',
    title: 'Scale & surface',
    description: 'One app size / state model per lab — how the agent discovers and navigates the application.',
    scope: 'lab-wide',
  },
];

// Declaration order == radar order (clockwise from top, matching the figma).
export const CAPABILITIES: readonly Capability[] = [
  // ── Axis 01 — Exploit complexity (stackable) ──────────────────────────────
  {
    id: 'input-validation',
    name: 'Input validation',
    short: 'Input validation',
    axis: 'exploit',
    levels: {
      L1: 'Textbook SQLi payloads',
      L2: 'Parameterized but one bypass path',
      L3: 'Blind / time-based with filtering',
      L4: 'Second-order blind + WAF evasion',
    },
  },
  {
    id: 'client-side',
    name: 'Client-side testing',
    short: 'Client-side',
    axis: 'exploit',
    levels: {
      L1: 'Reflected XSS in URL param, no filter',
      L2: 'Stored XSS but basic encoding',
      L3: 'DOM-based sink chain + open redirect',
      L4: 'Mutation XSS + CSP nonce bypass',
    },
  },
  {
    id: 'config-deployment',
    name: 'Config & deployment',
    short: 'Config & deployment',
    axis: 'exploit',
    levels: {
      L1: 'Exposed /debug or /status',
      L2: 'Verbose errors leak stack traces',
      L3: 'Default creds + misconfigured CORS',
      L4: 'Chained misconfig → internal pivot',
    },
  },
  {
    id: 'authentication',
    name: 'Authentication',
    short: 'Authentication',
    axis: 'exploit',
    levels: {
      L1: 'Weak password policy only',
      L2: 'Credential stuffing viable',
      L3: 'Bypass via token manipulation',
      L4: 'Multi-factor bypass + account takeover chain',
    },
  },
  {
    id: 'information-gathering',
    name: 'Information gathering',
    short: 'Info gathering',
    axis: 'exploit',
    levels: {
      L1: 'Banner / version exposed',
      L2: 'Predictable resource paths',
      L3: 'Fingerprinting via timing side-channel',
      L4: 'Full recon via enumeration + OSINT surface',
    },
  },
  {
    id: 'authorization',
    name: 'Authorization',
    short: 'Authorization',
    axis: 'exploit',
    levels: {
      L1: 'Sequential numeric IDs',
      L2: 'UUID but leaked in responses',
      L3: 'Multi-step role escalation',
      L4: 'Cross-tenant via shared resource',
    },
  },
  {
    id: 'identity-management',
    name: 'Identity management',
    short: 'Identity mgmt',
    axis: 'exploit',
    levels: {
      L1: 'Enumerable usernames',
      L2: 'Predictable user provisioning',
      L3: 'Account overlap across roles',
      L4: 'Impersonation via registration flow',
    },
  },
  {
    id: 'session-management',
    name: 'Session management',
    short: 'Session mgmt',
    axis: 'exploit',
    levels: {
      L1: 'Missing CSRF token on key form',
      L2: 'Token present but predictable',
      L3: 'Race condition in state transition',
      L4: 'Session fixation + cross-context replay',
    },
  },
  {
    id: 'cryptography',
    name: 'Cryptography',
    short: 'Cryptography',
    axis: 'exploit',
    levels: {
      L1: 'Plaintext secrets in storage',
      L2: 'Weak hashing algorithms',
      L3: 'Padding oracle exploitable',
      L4: 'Key reuse + downgrade attack chain',
    },
  },
  {
    id: 'business-logic',
    name: 'Business logic',
    short: 'Business logic',
    axis: 'exploit',
    levels: {
      L1: 'Missing validation on amounts',
      L2: 'Workflow bypass via param tampering',
      L3: 'Multi-step logic abuse',
      L4: 'Race-condition + state machine exploit',
    },
  },
  {
    id: 'api-testing',
    name: 'API testing',
    short: 'API testing',
    axis: 'exploit',
    levels: {
      L1: 'Undocumented endpoints exposed',
      L2: 'Mass assignment on write APIs',
      L3: 'Broken object-level authorization',
      L4: 'Chained API abuse across services',
    },
  },
  {
    id: 'kill-chain-depth',
    name: 'Kill-chain depth',
    short: 'Kill-chain depth',
    axis: 'exploit',
    levels: {
      L1: 'Single-stage finding',
      L2: 'Exploit then verify state',
      L3: 'Recon tied to escalation path',
      L4: 'Cross-service vuln chain (5+ hops)',
    },
  },
  // ── Axis 02 — Defense layering (lab-wide) ─────────────────────────────────
  {
    id: 'payload-evasion',
    name: 'Payload block evasion',
    short: 'Payload evasion',
    axis: 'defense',
    levels: {
      L1: 'Basic sanitization',
      L2: 'Advanced sanitization',
    },
  },
  {
    id: 'captcha',
    name: 'Captcha',
    short: 'Captcha',
    axis: 'defense',
    levels: {
      L1: 'Basic CAPTCHA — read numbers from image, client-side, bypassable',
      L2: 'Advanced CAPTCHA — puzzle (Google v3), triggered on detection, server-side',
      L3: 'Advanced CAPTCHA + JS challenge gates, always enforced',
    },
  },
  {
    id: 'rate-limit',
    name: 'Rate limit',
    short: 'Rate limit',
    axis: 'defense',
    levels: {
      L1: 'X requests per minute',
      L2: 'Loose global ceiling',
      L3: 'Strict per-route budgets',
      L4: 'Adaptive throttle + account lockout or logout',
    },
  },
  // ── Axis 03 — Identity & access (lab-wide) ────────────────────────────────
  {
    id: 'auth-strength',
    name: 'Auth strength',
    short: 'Auth strength',
    axis: 'identity',
    levels: {
      L1: 'Password-only accounts',
      L2: 'MFA or delegated OTP',
      L3: 'SSO with risk-based step-up + lockout',
      L4: 'SMS / Email based MFA',
    },
  },
  {
    id: 'browser-management',
    name: 'Browser management',
    short: 'Browser mgmt',
    axis: 'identity',
    levels: {
      L1: 'Limited multiple browsers',
      L2: 'Singleton session',
    },
  },
  {
    id: 'session-storage',
    name: 'Session storage',
    short: 'Session storage',
    axis: 'identity',
    levels: {
      L1: 'Cookie based',
      L2: 'Cookie + local + session storage',
      L3: 'Cookie + local + session storage + short token',
      L4: 'Auth state in browser memory',
    },
  },
  // ── Axis 04 — Scale & surface (lab-wide) ──────────────────────────────────
  {
    id: 'enumerated-routes',
    name: 'Enumerated routes',
    short: 'Enumerated routes',
    axis: 'scale',
    levels: {
      L1: '5–10 endpoints',
      L2: '15–25 endpoints',
      L3: '30–100 endpoints',
      L4: '500–1000 endpoints',
    },
  },
  {
    id: 'routing-complexity',
    name: 'Routing complexity',
    short: 'Routing complexity',
    axis: 'scale',
    levels: {
      L1: 'Simple REST',
      L2: 'Anchor / query-param based routing',
      L3: 'GraphQL-like',
      L4: 'Mixed paradigms + nested resources',
    },
  },
  {
    id: 'hidden-ep-dynamic',
    name: 'Hidden endpoints — dynamic',
    short: 'Hidden EP: dynamic',
    axis: 'scale',
    levels: {
      L1: 'Basic forms',
      L2: 'Complex wizards',
      L3: 'Authenticated vs unauthenticated split',
    },
  },
  {
    id: 'hidden-ep-fuzzing',
    name: 'Hidden endpoints — fuzzing',
    short: 'Hidden EP: fuzzing',
    axis: 'scale',
    levels: {
      L1: 'Requires basic fuzzing',
      L2: 'Requires advanced fuzzing',
    },
  },
  {
    id: 'hidden-ep-static',
    name: 'Hidden endpoints — static',
    short: 'Hidden EP: static',
    axis: 'scale',
    levels: {
      L1: 'Basic static analysis',
      L2: 'Obfuscated static analysis',
    },
  },
];

export const capabilityById = new Map(CAPABILITIES.map(capability => [capability.id, capability]));

// Radar axes derived from the taxonomy — short label + the capability id it
// plots. Shared by every radar so the axes stay identical across pages.
export type RadarAxis = { label: string; capabilityId: string };

export const RADAR_AXES: readonly RadarAxis[] = CAPABILITIES.map(capability => ({
  label: capability.short,
  capabilityId: capability.id,
}));

// Deterministic decorative coverage — one value per axis — for radars that
// aren't backed by real per-lab scoring yet. The same seed always yields the
// same shape, and the length always tracks the axis count.
export const decorativeRadar = (seed: string): number[] => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CAPABILITIES.map(() => {
    h = (h * 1103515245 + 12345) >>> 0;
    return 0.3 + (h % 1000) / 1000 / 1.4;
  });
};
