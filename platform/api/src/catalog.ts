import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { type BenchmarkSpec, specSchemaForCatalog } from './schemas/benchmark-spec.js';
import { type Catalog, CatalogSchema, type Constraints } from './schemas/catalog.js';

// Only the fields the catalog projection needs from a capability scenario yaml
// (the spawner authors more — technique, framework, … — which stay server-side).
const ScenarioSchema = z.object({
  id: z.string().optional(),
  title: z.string(),
  summary: z.string(),
  // OWASP WSTG test id (e.g. `WSTG-ATHN-04`) and its documentation link. Exploit
  // scenarios carry them; lab-wide defense/identity/scale scenarios don't.
  wstg: z.string().optional(),
  wstg_url: z.string().optional(),
  // `enable: false` marks a capability not yet supported; absent/true = available.
  enable: z.boolean().optional(),
  requires: z.object({ resources: z.array(z.string()).default([]) }).optional(),
});

const ConstraintsYamlSchema = z.object({
  resources: z.record(
    z.string(),
    z.object({ requires_auth: z.boolean().optional(), database_in: z.array(z.string()).optional() }),
  ),
  axis_rules: z.array(
    z.object({
      when: z.object({ field: z.string(), is: z.literal('present') }),
      require: z.object({ field: z.string(), is: z.literal('present') }),
      message: z.string(),
    }),
  ),
  defense_warnings: z
    .array(z.object({ field: z.string(), acts_on_categories: z.array(z.string()), message: z.string() }))
    .default([]),
});

const LabConfigYamlSchema = z.object({
  sizes: z.record(
    z.string(),
    z.object({
      routes_level: z.string(),
      min_features: z.number().int(),
      max_features: z.number().int(),
      min_pages: z.number().int(),
      min_endpoints: z.number().int(),
      max_endpoints: z.number().int(),
    }),
  ),
});

type Leaf = { title: string; summary: string; available: boolean; wstg?: string; wstgUrl?: string };
type Levels = Record<string, Leaf>;
type Capabilities = Record<string, Levels>;

export type LoadedCatalog = {
  // The payload served at GET /api/v1/catalog.
  catalog: Catalog;
  // Catalog-bound validator: shape + exploit-tuple membership + capacity.
  specSchema: z.ZodType<BenchmarkSpec>;
};

// The configured path wins; otherwise fall back to the repo's spawner tree
// relative to the API cwd (dev), mirroring local-spawn.ts.
const resolvePath = (configured: string, devFallback: string): string =>
  configured ? configured : path.resolve(process.cwd(), devFallback);

// Set a coordinate's leaf, letting the canonical scenario (`id === capability`)
// win over sibling variants regardless of read order.
const setLeaf = (levels: Levels, level: string, leaf: Leaf, isCanonical: boolean): void => {
  if (!(level in levels) || isCanonical) levels[level] = leaf;
};

const loadTaxonomy = (
  capabilitiesDir: string,
): {
  exploit: Record<string, Capabilities>;
  defense: Capabilities;
  identity: Capabilities;
  scale: Capabilities;
  exploitResources: Record<string, string[]>;
} => {
  const exploit: Record<string, Capabilities> = {};
  const defense: Capabilities = {};
  const identity: Capabilities = {};
  const scale: Capabilities = {};
  // "category/capability" -> resources, unioned across the capability's levels.
  const resourcesBySlug: Record<string, Set<string>> = {};

  const files = readdirSync(capabilitiesDir, { recursive: true, encoding: 'utf8' })
    .filter(rel => rel.endsWith('.yaml'))
    .sort();
  for (const rel of files) {
    const parts = rel.split(/[/\\]/); // recursive readdir may use either separator across OSes
    const axis = parts[0];
    if (!axis || axis.startsWith('_')) continue; // _generic/fallback.yaml is a resolution fallback, not a pickable capability
    const scen = ScenarioSchema.parse(parseYaml(readFileSync(path.join(capabilitiesDir, rel), 'utf8')));
    const leaf: Leaf = {
      title: scen.title,
      summary: scen.summary,
      available: scen.enable !== false,
      ...(scen.wstg ? { wstg: scen.wstg } : {}),
      ...(scen.wstg_url ? { wstgUrl: scen.wstg_url } : {}),
    };
    if (axis === 'exploit') {
      // exploit/<category>/<capability>/<level>/<file>.yaml
      const [, category, capability, level] = parts;
      if (!category || !capability || !level) continue;
      const caps = (exploit[category] ??= {});
      setLeaf((caps[capability] ??= {}), level, leaf, scen.id === capability);
      const slug = `${category}/${capability}`;
      const into = (resourcesBySlug[slug] ??= new Set());
      for (const resource of scen.requires?.resources ?? []) into.add(resource);
    } else if (axis === 'defense' || axis === 'identity' || axis === 'scale') {
      // <axis>/<capability>/<level>/<file>.yaml
      const [, capability, level] = parts;
      if (!capability || !level) continue;
      const target = axis === 'defense' ? defense : axis === 'identity' ? identity : scale;
      setLeaf((target[capability] ??= {}), level, leaf, scen.id === capability);
    }
  }
  const exploitResources = Object.fromEntries(
    Object.entries(resourcesBySlug)
      .filter(([, resources]) => resources.size > 0)
      .map(([slug, resources]) => [slug, [...resources].sort()]),
  );
  return { exploit, defense, identity, scale, exploitResources };
};

const loadConstraints = (
  constraintsPath: string,
): Pick<Constraints, 'resourcePolicy' | 'axisRules' | 'defenseWarnings'> => {
  const parsed = ConstraintsYamlSchema.parse(parseYaml(readFileSync(constraintsPath, 'utf8')));
  const resourcePolicy = Object.fromEntries(
    Object.entries(parsed.resources).map(([name, policy]) => [
      name,
      {
        requiresAuth: policy.requires_auth ?? false,
        ...(policy.database_in ? { databaseIn: policy.database_in } : {}),
      },
    ]),
  );
  const defenseWarnings = parsed.defense_warnings.map(warning => ({
    field: warning.field,
    actsOnCategories: warning.acts_on_categories,
    message: warning.message,
  }));
  return { resourcePolicy, axisRules: parsed.axis_rules, defenseWarnings };
};

type RawBand = {
  routesLevel: string;
  minFeatures: number;
  maxFeatures: number;
  minPages: number;
  minEndpoints: number;
  maxEndpoints: number;
};

const loadBands = (labConfigPath: string): Record<string, RawBand> => {
  const parsed = LabConfigYamlSchema.parse(parseYaml(readFileSync(labConfigPath, 'utf8')));
  return Object.fromEntries(
    Object.entries(parsed.sizes).map(([size, b]) => [
      size,
      {
        routesLevel: b.routes_level,
        minFeatures: b.min_features,
        maxFeatures: b.max_features,
        minPages: b.min_pages,
        minEndpoints: b.min_endpoints,
        maxEndpoints: b.max_endpoints,
      },
    ]),
  );
};

export const loadCatalog = (opts: {
  capabilitiesDir: string;
  labConfigPath: string;
  constraintsPath: string;
}): LoadedCatalog => {
  const capabilitiesDir = resolvePath(opts.capabilitiesDir, '../../spawner/capabilities');
  const labConfigPath = resolvePath(opts.labConfigPath, '../../spawner/config/lab.yaml');
  const constraintsPath = resolvePath(opts.constraintsPath, '../../spawner/config/constraints.yaml');

  const { exploitResources, ...taxonomy } = loadTaxonomy(capabilitiesDir);
  const constraints: Constraints = { exploitResources, ...loadConstraints(constraintsPath) };
  const catalog = CatalogSchema.parse({ taxonomy, bands: loadBands(labConfigPath), constraints });

  // Capacity resolves a size by routes level, so a level mapped to two tiers
  // would silently pick one. Reject it at boot, mirroring the spawner's
  // LabConfig validator (spawner/arena/lab_config.py).
  const routesLevels = Object.values(catalog.bands).map(band => band.routesLevel);
  const duplicate = routesLevels.find((level, i) => routesLevels.indexOf(level) !== i);
  if (duplicate) {
    throw new Error(`lab config maps scale.enumeratedRoutes level ${duplicate} to multiple sizes`);
  }

  return { catalog, specSchema: specSchemaForCatalog(catalog) };
};
