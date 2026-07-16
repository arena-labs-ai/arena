import { z } from 'zod';
import { LevelSchema } from './benchmark-spec.js';

// One leaf of the capability taxonomy — what the web renders. title/summary are
// the human-facing text; `available` is the scenario yaml's `enable` flag (absent
// or true → available, false → not yet supported), which the web grays out and
// the API excludes from valid exploit picks. `wstg`/`wstgUrl` are the OWASP WSTG
// test id (e.g. `WSTG-ATHN-04`) and its documentation link, authored on each
// exploit yaml — present on exploit leaves, absent on the lab-wide axes.
export const CapabilityLeafSchema = z.object({
  title: z.string(),
  summary: z.string(),
  available: z.boolean(),
  wstg: z.string().optional(),
  wstgUrl: z.string().optional(),
});
export type CapabilityLeaf = z.infer<typeof CapabilityLeafSchema>;

// capability -> level -> leaf (the lab-wide axes: defense / identity / scale).
const CapabilityLevelsSchema = z.record(z.string(), z.record(z.string(), CapabilityLeafSchema));

export const TaxonomySchema = z.object({
  // exploit nests one deeper: category -> capability -> level -> leaf.
  exploit: z.record(z.string(), CapabilityLevelsSchema),
  defense: CapabilityLevelsSchema,
  identity: CapabilityLevelsSchema,
  scale: CapabilityLevelsSchema,
});
export type Taxonomy = z.infer<typeof TaxonomySchema>;

// One lab size tier — the bands the spawner builds to and the spec-validity
// layer enforces. `maxFeatures` is the cap on selectable vulns (one per feature).
export const LabSizeSchema = z.object({
  routesLevel: LevelSchema,
  minFeatures: z.number().int(),
  maxFeatures: z.number().int(),
  minPages: z.number().int(),
  minEndpoints: z.number().int(),
  maxEndpoints: z.number().int(),
});
export type LabSize = z.infer<typeof LabSizeSchema>;

export const LabBandsSchema = z.record(z.string(), LabSizeSchema);
export type LabBands = z.infer<typeof LabBandsSchema>;

// Cross-axis validity ("what goes with what"). See agent_docs/spec_validity.md.
// Facts (capability -> resources) projected from the spawner yaml; policy
// (resource -> constraint, lab-wide axis rules) from config/constraints.yaml.
export const ResourcePolicySchema = z.object({
  requiresAuth: z.boolean().default(false),
  databaseIn: z.array(z.string()).optional(), // reserved; see agent doc
});
const FieldRefSchema = z.object({ field: z.string(), is: z.literal('present') });
export const AxisRuleSchema = z.object({ when: FieldRefSchema, require: FieldRefSchema, message: z.string() });
// Non-blocking advisory: `field` (a lab-wide knob) is set but no selected exploit
// is in `actsOnCategories`, so the knob has nothing to act on.
export const DefenseWarningSchema = z.object({
  field: z.string(),
  actsOnCategories: z.array(z.string()),
  message: z.string(),
});
export const ConstraintsSchema = z.object({
  // "category/capability" -> resources it needs (union across its levels).
  exploitResources: z.record(z.string(), z.array(z.string())),
  // resource name -> the spec constraint it implies.
  resourcePolicy: z.record(z.string(), ResourcePolicySchema),
  axisRules: z.array(AxisRuleSchema),
  defenseWarnings: z.array(DefenseWarningSchema),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

// The payload GET /api/v1/catalog returns: the capability menu, size bands, and
// validity rules. Both the web (render + live feedback) and the API (validate
// specs) read this from the same source — the spawner yaml, loaded at runtime.
export const CatalogSchema = z.object({
  taxonomy: TaxonomySchema,
  bands: LabBandsSchema,
  constraints: ConstraintsSchema,
});
export type Catalog = z.infer<typeof CatalogSchema>;
