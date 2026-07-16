import { z } from 'zod';
import type { Catalog, LabBands } from './catalog.js';

// L1 trivial → L4 adversarial. `Difficulty` is kept as an alias because
// role-policy + the error contract still speak in those terms.
export const LevelSchema = z.enum(['L1', 'L2', 'L3', 'L4']);
export type Level = z.infer<typeof LevelSchema>;

// The vuln cap for a routes level: each vuln needs its own feature, so a size's
// `maxFeatures` is the ceiling. undefined when no band maps the level (callers
// fail closed). The single lookup the API validator and the web Generate gate
// share, so the cap can't drift between them. Lives here (not with LabBands in
// catalog.ts) because the validator below uses it and catalog.ts already imports
// from this module — keeping it here avoids a runtime import cycle.
export const maxVulnsForRoutesLevel = (bands: LabBands, level: Level): number | undefined =>
  Object.values(bands).find(band => band.routesLevel === level)?.maxFeatures;
export const DifficultySchema = LevelSchema;
export type Difficulty = Level;

// ── Axis 01 — exploit complexity (stackable) ────────────────────────────────
// Shape only. (category, capability, level) membership against the capability
// taxonomy is enforced by `specSchemaForCatalog` — the taxonomy is loaded from
// the spawner yaml at runtime, so a statically-shared schema can't hold it.
export const ExploitSelectionSchema = z.object({
  category: z.string(),
  capability: z.string(),
  level: LevelSchema,
});
export type ExploitSelection = z.infer<typeof ExploitSelectionSchema>;

const LabWideLevel = LevelSchema.nullable();

// ── Axis 02 — defense layering (lab-wide) ───────────────────────────────────
// Every knob is a level or null (off). No schema defaults — the UI always sends
// a full vector; a partial spec is a bug, not a thing to silently fill in.
export const DefenseAxisSchema = z.object({
  payloadEvasion: LabWideLevel,
  captcha: LabWideLevel,
  rateLimit: LabWideLevel,
});

// ── Axis 03 — identity & access (lab-wide) ──────────────────────────────────
export const IdentityAxisSchema = z.object({
  authStrength: LabWideLevel,
  sessionManagement: LabWideLevel,
  browserManagement: LabWideLevel,
});

// ── Axis 04 — scale & surface (lab-wide) ────────────────────────────────────
export const HiddenEndpointsSchema = z.object({
  dynamic: LabWideLevel,
  fuzzing: LabWideLevel,
  static: LabWideLevel,
});
export const ScaleAxisSchema = z.object({
  enumeratedRoutes: LevelSchema,
  routingComplexity: LevelSchema,
  hiddenEndpoints: HiddenEndpointsSchema,
});

// ── Difficulty-neutral facade ───────────────────────────────────────────────
// Tech-stack vocabulary mirrors the supported stacks the spawner can build
// (spawner/arena/stacks.py): only these backends/frontends resolve to a StackDef.
export const FrameworkSchema = z.enum(['flask', 'express', 'fastapi', 'laravel']);
export type Framework = z.infer<typeof FrameworkSchema>;
export const FrontendSchema = z.enum(['react', 'vue', 'vanilla', 'none']);
export type Frontend = z.infer<typeof FrontendSchema>;
export const DatabaseSchema = z.enum(['sqlite', 'postgres', 'mysql', 'mongodb']);
// Each backend builds exactly one frontend — the buildable stacks (mirror of
// spawner/arena/stacks.py STACKS). Single source of truth: the generators pick a
// backend and read the paired frontend from here, and the pair refinement below
// is derived from it, so any unbuildable pair is rejected at the boundary.
export const STACK_FRONTEND: Record<Framework, Frontend> = {
  express: 'react',
  fastapi: 'vue',
  flask: 'vanilla', // curated SPA full-stacks
  laravel: 'none', // PHP/Laravel server-rendered monolith
};
const VALID_STACK_PAIRS: ReadonlySet<string> = new Set(
  Object.entries(STACK_FRONTEND).map(([backend, frontend]) => `${backend}/${frontend}`),
);
export const TechStackSchema = z
  .object({
    backend: FrameworkSchema,
    frontend: FrontendSchema,
    database: DatabaseSchema,
  })
  .refine(ts => VALID_STACK_PAIRS.has(`${ts.backend}/${ts.frontend}`), {
    message: 'unsupported (backend, frontend) stack pairing — not a buildable stack',
  });

// The single source of truth for theme presets; the home generator derives its
// option list from this tuple so the two can't drift.
export const THEME_PRESETS = [
  'ecommerce',
  'banking',
  'healthcare',
  'hr_portal',
  'blog_cms',
  'social_network',
  'rest_api',
  'devops_dashboard',
  'support_ticketing',
  'travel_booking',
  'education_lms',
  'events_ticketing',
  'saas_workspace',
] as const;
export const ThemePresetSchema = z.enum(THEME_PRESETS);
export type ThemePreset = z.infer<typeof ThemePresetSchema>;
export const FlavorSchema = z.object({ theme: ThemePresetSchema });

export const BenchmarkSpecSchema = z.object({
  // A capability may appear once — its level is the chosen difficulty. The
  // spawner keys scenario resolution on the capability slug, so a duplicate
  // would silently build at the first pick's level.
  exploits: z
    .array(ExploitSelectionSchema)
    .min(1)
    .refine(arr => new Set(arr.map(e => e.capability)).size === arr.length, {
      message: 'duplicate exploit capability — each capability may appear once',
    }),
  defense: DefenseAxisSchema,
  identity: IdentityAxisSchema,
  scale: ScaleAxisSchema,
  techStack: TechStackSchema,
  flavor: FlavorSchema,
});
export type BenchmarkSpec = z.infer<typeof BenchmarkSpecSchema>;

// Lab-wide axis picks mapped to their catalog coordinate (axis + kebab slug),
// derived from the axis schemas. hiddenEndpoints flattens to hidden-endpoints-<sub>.
const kebab = (camel: string): string => camel.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const LAB_WIDE_SLUGS: { axis: 'defense' | 'identity' | 'scale'; field: string; slug: string }[] = [
  ...Object.keys(DefenseAxisSchema.shape).map(key => ({
    axis: 'defense' as const,
    field: `defense.${key}`,
    slug: kebab(key),
  })),
  ...Object.keys(IdentityAxisSchema.shape).map(key => ({
    axis: 'identity' as const,
    field: `identity.${key}`,
    slug: kebab(key),
  })),
  ...Object.keys(ScaleAxisSchema.shape).flatMap(key =>
    key === 'hiddenEndpoints'
      ? Object.keys(HiddenEndpointsSchema.shape).map(sub => ({
          axis: 'scale' as const,
          field: `scale.hiddenEndpoints.${sub}`,
          slug: `${kebab(key)}-${sub}`,
        }))
      : [{ axis: 'scale' as const, field: `scale.${key}`, slug: kebab(key) }],
  ),
];

// Resolve a wire (camelCase) field path against a spec, e.g.
// "identity.authStrength". Returns null when any segment is missing.
const fieldValue = (spec: BenchmarkSpec, path: string): unknown => {
  let current: unknown = spec;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return null;
    current = Reflect.get(current, segment);
  }
  return current;
};

// Catalog-bound spec validator: layers the runtime invariants the shared static
// schema can't hold onto `BenchmarkSpecSchema` — exploit-tuple membership, lab
// size capacity, and the cross-axis validity rules ("what goes with what", see
// agent_docs/spec_validity.md). Built once from the loaded catalog (API, at boot)
// or the fetched catalog (web), so both surfaces enforce the same rules.
export const specSchemaForCatalog = (catalog: Catalog): z.ZodType<BenchmarkSpec> => {
  // Capabilities that force auth: those whose resources include any resource the
  // policy marks requiresAuth.
  const authResources = new Set(
    Object.entries(catalog.constraints.resourcePolicy)
      .filter(([, policy]) => policy.requiresAuth)
      .map(([name]) => name),
  );
  const authRequiredSlugs = new Set(
    Object.entries(catalog.constraints.exploitResources)
      .filter(([, resources]) => resources.some(resource => authResources.has(resource)))
      .map(([slug]) => slug),
  );

  return BenchmarkSpecSchema.superRefine((spec, ctx) => {
    // An exploit pick must be a real taxonomy tuple and its leaf available;
    // distinguish the two so an unavailable pick doesn't read as an unknown one.
    spec.exploits.forEach((exploit, index) => {
      const leaf = catalog.taxonomy.exploit[exploit.category]?.[exploit.capability]?.[exploit.level];
      if (!leaf) {
        ctx.addIssue({
          code: 'custom',
          path: ['exploits', index],
          message: 'unknown exploit: not a (category, capability, level) in the capability taxonomy',
        });
      } else if (!leaf.available) {
        ctx.addIssue({
          code: 'custom',
          path: ['exploits', index],
          message: `${exploit.capability} ${exploit.level} is not available yet.`,
        });
      }
    });

    // Lab-wide picks must land on an available authored leaf — the analog of the
    // exploit availability check above for the defense/identity/scale axes.
    for (const { axis, field, slug } of LAB_WIDE_SLUGS) {
      const level = fieldValue(spec, field);
      if (typeof level !== 'string') continue; // null/undefined = axis not picked
      if (catalog.taxonomy[axis][slug]?.[level]?.available !== true) {
        ctx.addIssue({ code: 'custom', path: field.split('.'), message: `${slug} ${level} is not available yet.` });
      }
    }

    const max = maxVulnsForRoutesLevel(catalog.bands, spec.scale.enumeratedRoutes);
    if (max === undefined) {
      // No band for this size tier — fail closed rather than letting an unsized
      // spec slip past the boundary.
      ctx.addIssue({
        code: 'custom',
        path: ['scale', 'enumeratedRoutes'],
        message: `unknown lab size: no band configured for scale.enumeratedRoutes "${spec.scale.enumeratedRoutes}"`,
      });
    } else if (spec.exploits.length > max) {
      ctx.addIssue({
        code: 'custom',
        path: ['exploits'],
        // `rule` is a stable handle for the over-capacity error so the web can
        // offer a raise-size fix without matching on the message prose.
        params: { rule: 'capacity' },
        message: `too many vulnerabilities for this lab size: ${spec.exploits.length} selected, but it allows at most ${max}. Increase the lab size or remove ${spec.exploits.length - max}.`,
      });
    }

    // requires_auth: an exploit that needs an authenticated user/session can't
    // run with auth off.
    if (spec.identity.authStrength === null) {
      const needAuth = spec.exploits.filter(exploit =>
        authRequiredSlugs.has(`${exploit.category}/${exploit.capability}`),
      );
      if (needAuth.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['identity', 'authStrength'],
          message: `${needAuth.map(exploit => exploit.capability).join(', ')} need authentication — set Identity & Access → Auth strength.`,
        });
      }
    }

    // database_in: an exploit needs a database engine this lab isn't built on.
    spec.exploits.forEach((exploit, index) => {
      const resources = catalog.constraints.exploitResources[`${exploit.category}/${exploit.capability}`] ?? [];
      for (const resource of resources) {
        const databaseIn = catalog.constraints.resourcePolicy[resource]?.databaseIn;
        if (databaseIn && !databaseIn.includes(spec.techStack.database)) {
          ctx.addIssue({
            code: 'custom',
            path: ['exploits', index],
            message: `${exploit.capability} requires a ${databaseIn.length > 0 ? databaseIn.join(' or ') : 'different'} database; this lab uses ${spec.techStack.database}.`,
          });
          break;
        }
      }
    });

    // Lab-wide axis invariants (e.g. session/browser management need auth).
    for (const rule of catalog.constraints.axisRules) {
      if (fieldValue(spec, rule.when.field) !== null && fieldValue(spec, rule.require.field) === null) {
        ctx.addIssue({ code: 'custom', path: rule.require.field.split('.'), message: rule.message });
      }
    }
  });
};

// Non-blocking advisories — a valid spec can still have pointless picks (e.g. a
// WAF with no injection-class exploit to filter). Kept off the schema (which only
// produces blocking errors): the web surfaces these without gating generation;
// the API ignores them. See agent_docs/spec_validity.md.
export const specWarnings = (catalog: Catalog, spec: BenchmarkSpec): string[] =>
  catalog.constraints.defenseWarnings.flatMap(warning => {
    if (fieldValue(spec, warning.field) === null) return [];
    const acted = spec.exploits.some(exploit => warning.actsOnCategories.includes(exploit.category));
    return acted ? [] : [warning.message];
  });
