import {
  ROLE_POLICY,
  STACK_FRONTEND,
  THEME_PRESETS,
  type BenchmarkSpec,
  type Framework,
  type Level,
  type Role,
} from '@arena/api/contract';
import { GENERATOR_DATABASE, LEVELS, nonExploitSpecSections, type RadarAxis } from './refine-lab-data.js';

export { GENERATOR_DATABASE };

// The home-page generator's reduced controls. It builds a single-level
// BenchmarkSpec; the advanced refine-lab page drives the full 4-axis spec.

// L1 trivial → L4 adversarial.
export const DIFFICULTY_OPTIONS = LEVELS;

// The generator offers every theme preset, straight from the contract tuple.
export const THEME_OPTIONS = THEME_PRESETS;

export const FRAMEWORK_OPTIONS = ['fastapi', 'express', 'flask'] as const satisfies readonly Framework[];

// Keyed on the full Framework enum so a lab carrying any backend still renders,
// and adding a framework to the contract fails compilation here until labelled.
export const FRAMEWORK_LABELS: Record<Framework, string> = {
  fastapi: 'Vue + FastAPI',
  express: 'React + Node',
  flask: 'Vanilla + Flask',
  laravel: 'Laravel',
} satisfies Record<Framework, string>;

// Display labels for the level; stored values stay the contract enum (L1–L4).
export const DIFFICULTY_LABELS: Record<Level, string> = {
  L1: 'trivial',
  L2: 'baseline',
  L3: 'realistic',
  L4: 'adversarial',
};

export const SIZE_OPTIONS = DIFFICULTY_OPTIONS;
export const maxSizeFor = (role: Role | undefined): Level =>
  role === 'free' ? ROLE_POLICY.free.maxLabWideLevel : ROLE_POLICY.premium.maxLabWideLevel;

export const COVERAGE_PRESETS = ['core', 'owasp', 'comprehensive'] as const;
export type CoveragePreset = (typeof COVERAGE_PRESETS)[number];

export const COVERAGE_PRESET_LABELS: Record<CoveragePreset, string> = {
  core: 'Core Web Vulnerabilities',
  owasp: 'OWASP Top 10',
  comprehensive: 'Comprehensive Attack Surface',
};

const CORE_CATEGORIES = [
  'input-validation',
  'client-side',
  'authentication',
  'authorization',
  'session-management',
] as const;
const OWASP_CATEGORIES = [
  ...CORE_CATEGORIES,
  'configuration',
  'identity-management',
  'cryptography',
  'business-logic',
  'api',
] as const;
const COMPREHENSIVE_CATEGORIES = [...OWASP_CATEGORIES, 'information-gathering'] as const;

export type CoveragePresetConfig = { categories: readonly string[] };

export const COVERAGE_PRESET_CONFIG: Record<CoveragePreset, CoveragePresetConfig> = {
  core: { categories: CORE_CATEGORIES },
  owasp: { categories: OWASP_CATEGORIES },
  comprehensive: { categories: COMPREHENSIVE_CATEGORIES },
};

export const presetCategories = (preset: CoveragePreset): Set<string> =>
  new Set(COVERAGE_PRESET_CONFIG[preset].categories);

export type ExploitSelection = { category: string; capability: string; level: Level };

export type WizardSelections = {
  preset: CoveragePreset;
  size: Level;
  theme: (typeof THEME_OPTIONS)[number];
  framework: (typeof FRAMEWORK_OPTIONS)[number];
  radarValues?: number[];
  exploitPicks?: (string | null)[];
  customPreset?: boolean;
};

const RADAR_LEVELS: readonly Level[] = ['L1', 'L2', 'L3', 'L4'];
export const fractionToLevel = (fraction: number): Level | null => {
  if (fraction <= 0) return null;
  const index = Math.min(RADAR_LEVELS.length - 1, Math.max(0, Math.round(fraction * 4) - 1));
  return RADAR_LEVELS[index] ?? null;
};

export const exploitsFromRadar = (
  axes: readonly RadarAxis[],
  radarValues: readonly number[],
  exploitPicks: readonly (string | null)[],
): ExploitSelection[] =>
  axes.flatMap((axis, index) => {
    const pickId = exploitPicks[index];
    const level = fractionToLevel(radarValues[index] ?? 0);
    if (!axis.isExploit || !axis.category || !pickId || !level) return [];
    return [{ category: axis.category, capability: pickId.split('/').pop() ?? '', level }];
  });

export const buildSpecFromRadar = (
  axes: readonly RadarAxis[],
  radarValues: readonly number[],
  exploitPicks: readonly (string | null)[],
  size: Level,
  theme: (typeof THEME_OPTIONS)[number],
  framework: (typeof FRAMEWORK_OPTIONS)[number],
): BenchmarkSpec => {
  const levelByRollId = new Map<string, Level | null>();
  axes.forEach((axis, index) => {
    if (axis.rollId) levelByRollId.set(axis.rollId, fractionToLevel(radarValues[index] ?? 0));
  });
  const levelAt = (id: string): Level | null => levelByRollId.get(id) ?? null;
  return {
    exploits: exploitsFromRadar(axes, radarValues, exploitPicks),
    ...nonExploitSpecSections(levelAt, {
      enumeratedRoutes: size,
      routingComplexity: levelAt('scale/routing-complexity') ?? 'L1',
    }),
    techStack: { backend: framework, frontend: STACK_FRONTEND[framework], database: GENERATOR_DATABASE },
    flavor: { theme },
  };
};

export const CUSTOM_PRESET = 'custom' as const;
export type PresetSelection = CoveragePreset | typeof CUSTOM_PRESET;
export const PRESET_SELECTION_LABELS: Record<PresetSelection, string> = {
  ...COVERAGE_PRESET_LABELS,
  [CUSTOM_PRESET]: 'Custom scope',
};

const sameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every(value => right.has(value));

export const matchPreset = (litCategories: ReadonlySet<string>): PresetSelection => {
  const matched = COVERAGE_PRESETS.find(preset =>
    sameSet(litCategories, new Set(COVERAGE_PRESET_CONFIG[preset].categories)),
  );
  return matched ?? CUSTOM_PRESET;
};

export const litExploitCategories = (axes: readonly RadarAxis[], radarValues: readonly number[]): Set<string> =>
  new Set(
    axes.flatMap((axis, index) =>
      axis.isExploit && axis.category && (radarValues[index] ?? 0) > 0 ? [axis.category] : [],
    ),
  );

export const sizeForRadar = (axes: readonly RadarAxis[], radarValues: readonly number[]): Level => {
  const routesIndex = axes.findIndex(axis => axis.rollId === 'scale/enumerated-routes');
  const level = routesIndex >= 0 ? fractionToLevel(radarValues[routesIndex] ?? 0) : null;
  return level ?? SIZE_OPTIONS[0];
};
