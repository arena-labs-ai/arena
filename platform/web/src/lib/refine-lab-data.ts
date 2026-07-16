import {
  STACK_FRONTEND,
  type BenchmarkSpec,
  type Catalog,
  type CapabilityLeaf,
  type Taxonomy,
} from '@arena/api/contract';
import { LEVELS, type Level } from './levels.js';

export { LEVELS, type Level };

// Drives how far a selected vuln pushes its category's radar axis out — a higher
// chosen level reaches further toward the edge.
export const LEVEL_WEIGHT: Record<Level, number> = { L1: 0.25, L2: 0.5, L3: 0.75, L4: 1 };

export const GENERATOR_DATABASE = 'sqlite';

export type CatalogItem = {
  id: string;
  name: string;
  selected: boolean;
  level: Level;
  // The levels this capability actually has on disk; the picker is constrained to these.
  levels: readonly Level[];
  // Whether the capability is supported yet (catalog leaf `available`). Not-yet-
  // supported capabilities render grayed out and can't be selected.
  available: boolean;
  // OWASP WSTG test id (e.g. `WSTG-ATHN-04`) and its documentation link, shared
  // across the capability's levels. Present for exploit vulns, absent for lab-wide axes.
  wstg?: string;
  wstgUrl?: string;
};

export type CatalogGroup = {
  id: string;
  title: string;
  defaultExpanded: boolean;
  items: readonly CatalogItem[];
};

export type CatalogSection = {
  id: string;
  title: string;
  description: string;
  // true  → groups render as collapsible category headers (vulnerability types)
  // false → the single group's items render as one flat list
  collapsibleGroups: boolean;
  groups: readonly CatalogGroup[];
};

// ── Catalog builders, derived at runtime from the capability taxonomy the API
// serves at GET /api/v1/catalog (sourced from the spawner/capabilities tree). Add
// a capability on disk → it flows through the endpoint into these; nothing is
// hand-maintained. ──────────────────────────────────────────────────────────────

type CapabilityRecord = Readonly<Record<string, Readonly<Record<string, CapabilityLeaf>>>>;

// Acronyms shown uppercase when humanizing capability/category slugs.
const ACRONYMS = new Set([
  'sql',
  'idor',
  'ssrf',
  'xss',
  'xxe',
  'csrf',
  'cors',
  'lfi',
  'rfi',
  'ssti',
  'api',
  'http',
  'https',
  'ldap',
  'orm',
  'nosql',
  'dom',
  'jwt',
  'mfa',
  'sso',
  'otp',
  'ria',
  'tls',
  'hsts',
  'xssi',
  'graphql',
  'ssi',
  'smtp',
  'imap',
  'xpath',
  'url',
]);
const humanize = (slug: string): string =>
  slug
    .split('-')
    .map(word => (ACRONYMS.has(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');

const byKey = <T>(entries: [string, T][]): [string, T][] => [...entries].sort((a, b) => a[0].localeCompare(b[0]));

// Order vulns by their WSTG test number (…-01, -02, … -10), not display name.
// Sub-tests (05.6, 01a) sort right after their base number. Items without a
// WSTG id fall to the end, then tie-break by name.
const wstgSortKey = (wstg: string | undefined): [number, string] => {
  const match = wstg?.match(/^WSTG-[A-Z]+-(\d+)(.*)$/);
  return match ? [Number(match[1]), match[2] ?? ''] : [Number.MAX_SAFE_INTEGER, ''];
};
const byWstgNumber = (a: CatalogItem, b: CatalogItem): number => {
  const [aNum, aSuffix] = wstgSortKey(a.wstg);
  const [bNum, bSuffix] = wstgSortKey(b.wstg);
  return aNum - bNum || aSuffix.localeCompare(bSuffix) || a.name.localeCompare(b.name);
};

// Only available levels are offered — an unavailable one would be selectable yet
// rejected by the shared validator.
const availableLevels = (levels: Readonly<Record<string, CapabilityLeaf>>): Level[] =>
  LEVELS.filter(level => levels[level]?.available);

const toItem = (
  idPrefix: string,
  capability: string,
  levels: Readonly<Record<string, CapabilityLeaf>>,
): CatalogItem => {
  const levelsAvailable = availableLevels(levels);
  // wstg/wstgUrl are consistent across a capability's levels; take from any leaf.
  const leaf = Object.values(levels).find(l => l.wstg);
  return {
    id: `${idPrefix}/${capability}`,
    name: humanize(capability),
    selected: false,
    level: levelsAvailable[0] ?? LEVELS[0],
    levels: levelsAvailable,
    available: levelsAvailable.length > 0,
    ...(leaf?.wstg ? { wstg: leaf.wstg } : {}),
    ...(leaf?.wstgUrl ? { wstgUrl: leaf.wstgUrl } : {}),
  };
};

const itemsFor = (idPrefix: string, capabilities: CapabilityRecord): CatalogItem[] =>
  byKey(Object.entries(capabilities)).map(([capability, levels]) => toItem(idPrefix, capability, levels));

// Axis 01 — exploit complexity: one collapsible group per WSTG category.
export const buildVulnGroups = (taxonomy: Taxonomy): readonly CatalogGroup[] =>
  byKey(Object.entries(taxonomy.exploit)).map(([category, capabilities]) => ({
    id: `exploit/${category}`,
    title: humanize(category),
    defaultExpanded: false,
    items: [...itemsFor(`exploit/${category}`, capabilities)].sort(byWstgNumber),
  }));

const labwideSection = (
  axis: string,
  title: string,
  description: string,
  capabilities: CapabilityRecord,
): CatalogSection => ({
  id: axis,
  title,
  description,
  collapsibleGroups: false,
  groups: [{ id: axis, title: '', defaultExpanded: true, items: itemsFor(axis, capabilities) }],
});

export type RadarAxis = {
  label: string;
  itemIds: readonly string[];
  isExploit: boolean;
  category?: string;
  rollId?: string;
  rollLevels?: readonly Level[];
  exploitCaps?: readonly { id: string; levels: readonly Level[] }[];
  requiresAuth?: boolean;
};

export const dbIncompatibleExploits = (constraints: Catalog['constraints'], database: string): Set<string> => {
  const incompatible = new Set<string>();
  for (const [slug, resources] of Object.entries(constraints.exploitResources)) {
    const blocked = resources.some(resource => {
      const databaseIn = constraints.resourcePolicy[resource]?.databaseIn;
      return databaseIn !== undefined && !databaseIn.includes(database);
    });
    if (blocked) incompatible.add(`exploit/${slug}`);
  }
  return incompatible;
};

export const authRequiringExploitIds = (constraints: Catalog['constraints']): Set<string> => {
  const requiring = new Set<string>();
  for (const [slug, resources] of Object.entries(constraints.exploitResources)) {
    if (resources.some(resource => constraints.resourcePolicy[resource]?.requiresAuth)) {
      requiring.add(`exploit/${slug}`);
    }
  }
  return requiring;
};

const labwideAxes = (axis: string, capabilities: CapabilityRecord): RadarAxis[] =>
  byKey(Object.entries(capabilities)).map(([capability, levels]) => ({
    label: humanize(capability),
    itemIds: [`${axis}/${capability}`],
    isExploit: false,
    rollId: `${axis}/${capability}`,
    rollLevels: availableLevels(levels),
  }));

export const buildRadarAxes = (
  taxonomy: Taxonomy,
  excludeExploits: ReadonlySet<string> = new Set(),
  authRequiringExploits: ReadonlySet<string> = new Set(),
): readonly RadarAxis[] => [
  ...byKey(Object.entries(taxonomy.exploit)).map(([category, capabilities]): RadarAxis => {
    const itemIds = byKey(Object.entries(capabilities)).map(([capability]) => `exploit/${category}/${capability}`);
    return {
      label: humanize(category),
      itemIds,
      isExploit: true,
      category,
      exploitCaps: byKey(Object.entries(capabilities))
        .map(([capability, levels]) => ({ id: `exploit/${category}/${capability}`, levels: availableLevels(levels) }))
        .filter(cap => cap.levels.length > 0 && !excludeExploits.has(cap.id)),
      requiresAuth: itemIds.some(id => authRequiringExploits.has(id)),
    };
  }),
  ...labwideAxes('defense', taxonomy.defense),
  ...labwideAxes('identity', taxonomy.identity),
  ...labwideAxes('scale', taxonomy.scale),
];

export const buildRefineSections = (taxonomy: Taxonomy): readonly CatalogSection[] => [
  {
    id: 'vuln-types',
    title: 'Adjust Vulnerability Types',
    description:
      'Choose the WSTG vulnerability classes and levels the lab should plant. Each pick is stackable and scored independently.',
    collapsibleGroups: true,
    groups: buildVulnGroups(taxonomy),
  },
  labwideSection(
    'defense',
    'Defence Layering',
    'Add lab-wide defensive controls the agent has to work around — payload-filter evasion, CAPTCHA, and rate limiting.',
    taxonomy.defense,
  ),
  labwideSection(
    'identity',
    'Identity & Access',
    'Shape the lab-wide auth, session, and browser model the agent must handle.',
    taxonomy.identity,
  ),
  labwideSection(
    'scale',
    'Scale & Surface',
    'Tune the size and shape of the attack surface — route count, routing style, and hidden-endpoint discovery.',
    taxonomy.scale,
  ),
];

// ── Selection → BenchmarkSpec ───────────────────────────────────────────────
export type ItemState = { selected: boolean; level: Level };
export type Selection = Record<string, ItemState>;

export const nonExploitSpecSections = (
  level: (id: string) => Level | null,
  requiredScale: { enumeratedRoutes: Level; routingComplexity: Level },
): Pick<BenchmarkSpec, 'defense' | 'identity' | 'scale'> => ({
  defense: {
    payloadEvasion: level('defense/payload-evasion'),
    captcha: level('defense/captcha'),
    rateLimit: level('defense/rate-limit'),
  },
  identity: {
    authStrength: level('identity/auth-strength'),
    sessionManagement: level('identity/session-management'),
    browserManagement: level('identity/browser-management'),
  },
  scale: {
    enumeratedRoutes: requiredScale.enumeratedRoutes,
    routingComplexity: requiredScale.routingComplexity,
    hiddenEndpoints: {
      dynamic: level('scale/hidden-endpoints-dynamic'),
      fuzzing: level('scale/hidden-endpoints-fuzzing'),
      static: level('scale/hidden-endpoints-static'),
    },
  },
});

// The advanced page configures the capability axes; flavor + tech stack are not
// (yet) collected here, so the caller supplies them. enumeratedRoutes /
// routingComplexity are required by the spec — they default to L1 when unpicked.
// `vulnGroups` is the taxonomy-derived group list (buildVulnGroups) the exploit
// picks are enumerated from.
export const buildSpecFromSelection = (
  vulnGroups: readonly CatalogGroup[],
  selection: Record<string, ItemState>,
  flavor: { theme: BenchmarkSpec['flavor']['theme']; backend: BenchmarkSpec['techStack']['backend'] },
): BenchmarkSpec => {
  const level = (id: string): Level | null => {
    const state = selection[id];
    return state?.selected ? state.level : null;
  };

  const exploits = vulnGroups.flatMap(group =>
    group.items.flatMap(item => {
      const state = selection[item.id];
      if (!state?.selected) return [];
      const category = group.id.slice('exploit/'.length);
      const capability = item.id.slice(group.id.length + 1);
      return [{ category, capability, level: state.level }];
    }),
  );

  // Exploit picks are derived from the taxonomy, so they can't drift. The
  return {
    exploits,
    ...nonExploitSpecSections(level, {
      enumeratedRoutes: level('scale/enumerated-routes') ?? 'L1',
      routingComplexity: level('scale/routing-complexity') ?? 'L1',
    }),
    techStack: { backend: flavor.backend, frontend: STACK_FRONTEND[flavor.backend], database: GENERATOR_DATABASE },
    flavor: { theme: flavor.theme },
  };
};
