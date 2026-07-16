import { describe, expect, it } from 'vitest';
import { loadCatalog } from '../src/catalog.js';
import { BenchmarkSpecSchema, specSchemaForCatalog, specWarnings } from '../src/schemas/benchmark-spec.js';

// The catalog-bound validator, loaded from the repo's spawner tree (empty paths
// → ../../spawner relative to the api cwd). This is what the API actually
// enforces: shape + exploit-tuple membership + capacity.
const { catalog, specSchema } = loadCatalog({ capabilitiesDir: '', labConfigPath: '', constraintsPath: '' });

// A full, valid BenchmarkSpec (the UI always sends a complete vector).
const validSpec = {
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
};

// The first `n` distinct (category, capability, level) tuples from the loaded
// taxonomy — guaranteed-real picks, so a rejection can only be about capacity.
const firstExploits = (n: number): { category: string; capability: string; level: string }[] => {
  const out: { category: string; capability: string; level: string }[] = [];
  for (const [category, caps] of Object.entries(catalog.taxonomy.exploit)) {
    for (const [capability, levels] of Object.entries(caps)) {
      const level = Object.keys(levels)[0];
      if (!level) continue;
      out.push({ category, capability, level });
      if (out.length === n) return out;
    }
  }
  return out;
};

describe('spec validation (catalog-bound)', () => {
  it('accepts a full, valid spec', () => {
    expect(specSchema.safeParse(validSpec).success).toBe(true);
  });

  it('accepts multiple stacked exploits and lab-wide levels', () => {
    const spec = {
      ...validSpec,
      exploits: [
        { category: 'authorization', capability: 'idor', level: 'L4' },
        { category: 'client-side', capability: 'dom-based-xss', level: 'L3' },
      ],
      defense: { payloadEvasion: null, captcha: null, rateLimit: 'L2' },
    };
    expect(specSchema.safeParse(spec).success).toBe(true);
  });

  it('rejects an unknown capability (not in the taxonomy)', () => {
    const spec = {
      ...validSpec,
      exploits: [{ category: 'input-validation', capability: 'not-a-real-capability', level: 'L1' }],
    };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('rejects a capability under the wrong category', () => {
    // sql-injection lives under input-validation, not authorization.
    const spec = {
      ...validSpec,
      exploits: [{ category: 'authorization', capability: 'sql-injection', level: 'L1' }],
    };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('rejects a bogus level (not in the enum)', () => {
    const spec = {
      ...validSpec,
      exploits: [{ category: 'input-validation', capability: 'sql-injection', level: 'L9' }],
    };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('rejects more vulnerabilities than the lab size allows', () => {
    const spec = { ...validSpec, exploits: firstExploits(6) };
    const result = specSchema.safeParse(spec);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some(issue => issue.message.includes('too many vulnerabilities'))).toBe(true);
    }
  });

  it('requires at least one exploit', () => {
    expect(specSchema.safeParse({ ...validSpec, exploits: [] }).success).toBe(false);
  });

  it('requires the lab-wide axes (no schema defaults)', () => {
    const { defense: _omitted, ...withoutDefense } = validSpec;
    expect(specSchema.safeParse(withoutDefense).success).toBe(false);
  });

  it('rejects a free-text theme', () => {
    const spec = { ...validSpec, flavor: { theme: 'my custom startup idea' } };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('rejects duplicate exploit capabilities', () => {
    // sql-injection picked twice — its level is the difficulty, so a capability
    // may appear only once.
    const spec = {
      ...validSpec,
      exploits: [
        { category: 'input-validation', capability: 'sql-injection', level: 'L1' },
        { category: 'input-validation', capability: 'sql-injection', level: 'L3' },
      ],
    };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('accepts a curated SPA stack pairing', () => {
    const spec = { ...validSpec, techStack: { backend: 'express', frontend: 'react', database: 'sqlite' } };
    expect(specSchema.safeParse(spec).success).toBe(true);
  });

  it('rejects an unbuildable (backend, frontend) pairing', () => {
    // flask + react is not a registered stack (react pairs with express); both
    // enums are individually valid, so only the pair refinement catches it.
    const spec = { ...validSpec, techStack: { backend: 'flask', frontend: 'react', database: 'sqlite' } };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('rejects an api-only stack (every lab must have a UI)', () => {
    // backend + no frontend is api-only; only the laravel monolith may omit a
    // frontend (it is server-rendered).
    const spec = { ...validSpec, techStack: { backend: 'flask', frontend: 'none', database: 'sqlite' } };
    expect(specSchema.safeParse(spec).success).toBe(false);
  });

  it('accepts the laravel monolith without a frontend', () => {
    const spec = { ...validSpec, techStack: { backend: 'laravel', frontend: 'none', database: 'mysql' } };
    expect(specSchema.safeParse(spec).success).toBe(true);
  });

  it('rejects an auth-requiring exploit when auth is off', () => {
    // idor needs multiple users → authentication; authStrength null is incoherent.
    const spec = {
      ...validSpec,
      exploits: [{ category: 'authorization', capability: 'idor', level: 'L2' }],
      identity: { authStrength: null, sessionManagement: null, browserManagement: null },
    };
    const result = specSchema.safeParse(spec);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some(issue => issue.message.includes('need authentication'))).toBe(true);
    }
  });

  it('accepts an exploit that needs no auth with auth off', () => {
    // dom-based-xss declares no auth-forcing resources.
    const spec = {
      ...validSpec,
      exploits: [{ category: 'client-side', capability: 'dom-based-xss', level: 'L1' }],
      identity: { authStrength: null, sessionManagement: null, browserManagement: null },
    };
    expect(specSchema.safeParse(spec).success).toBe(true);
  });

  it('rejects session management without authentication', () => {
    const spec = {
      ...validSpec,
      identity: { authStrength: null, sessionManagement: 'L1', browserManagement: null },
    };
    const result = specSchema.safeParse(spec);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some(issue => issue.message.includes('Session management needs authentication'))).toBe(
        true,
      );
    }
  });

  it('accepts session management when authentication is on', () => {
    const spec = {
      ...validSpec,
      identity: { authStrength: 'L1', sessionManagement: 'L2', browserManagement: null },
    };
    expect(specSchema.safeParse(spec).success).toBe(true);
  });

  it('rejects an exploit that needs a database the lab is not built on', () => {
    // nosql-injection needs mongodb; the lab uses sqlite.
    const spec = {
      ...validSpec,
      exploits: [{ category: 'input-validation', capability: 'nosql-injection', level: 'L1' }],
    };
    const result = specSchema.safeParse(spec);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some(issue => issue.message.includes('requires a mongodb database'))).toBe(true);
    }
  });
});

describe('spec warnings (non-blocking advisories)', () => {
  it('warns when a WAF has no injection-class exploit to act on', () => {
    const spec = BenchmarkSpecSchema.parse({
      ...validSpec,
      exploits: [{ category: 'authorization', capability: 'idor', level: 'L2' }],
      defense: { payloadEvasion: 'L1', captcha: null, rateLimit: null },
    });
    expect(specWarnings(catalog, spec).some(warning => warning.includes('Payload-filter evasion'))).toBe(true);
  });

  it('does not warn when the WAF has an injection-class exploit', () => {
    // sql-injection is input-validation, which payloadEvasion acts on.
    const spec = BenchmarkSpecSchema.parse({
      ...validSpec,
      defense: { payloadEvasion: 'L1', captcha: null, rateLimit: null },
    });
    expect(specWarnings(catalog, spec)).toEqual([]);
  });

  it('does not warn when the WAF is off', () => {
    const spec = BenchmarkSpecSchema.parse({
      ...validSpec,
      exploits: [{ category: 'authorization', capability: 'idor', level: 'L2' }],
    });
    expect(specWarnings(catalog, spec)).toEqual([]);
  });
});

describe('capability availability (the `enable` flag)', () => {
  it('loads exploit leaves as available (no enable flag on disk → available)', () => {
    expect(catalog.taxonomy.exploit['input-validation']?.['sql-injection']?.L1?.available).toBe(true);
  });

  it('rejects a pick whose catalog leaf is not available', () => {
    // Flip sql-injection L1 to unavailable and rebuild the validator: the spec
    // that validates everywhere else must now be rejected as an invalid pick.
    const patched = structuredClone(catalog);
    const leaf = patched.taxonomy.exploit['input-validation']?.['sql-injection']?.L1;
    expect(leaf).toBeDefined();
    if (leaf) leaf.available = false;
    expect(specSchemaForCatalog(patched).safeParse(validSpec).success).toBe(false);
  });

  it('rejects a lab-wide pick whose catalog leaf is not available', () => {
    // The exploit path above is covered; lab-wide axes (defense/identity/scale)
    // must be gated the same way. Flip defense/payload-evasion L1 unavailable and
    // select it: a static-valid (level-or-null) spec must now be rejected.
    const patched = structuredClone(catalog);
    const leaf = patched.taxonomy.defense['payload-evasion']?.L1;
    expect(leaf).toBeDefined();
    if (leaf) leaf.available = false;
    const spec = { ...validSpec, defense: { payloadEvasion: 'L1', captcha: null, rateLimit: null } };
    const result = specSchemaForCatalog(patched).safeParse(spec);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some(issue => issue.message.includes('payload-evasion L1 is not available'))).toBe(
        true,
      );
    }
  });
});
