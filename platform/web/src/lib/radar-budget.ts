import type { Level } from './levels.js';
import { LEVEL_WEIGHT, type RadarAxis } from './refine-lab-data.js';

export const radarAreaFraction = (values: number[]): number => {
  const axisCount = values.length;
  if (axisCount === 0) return 0;
  let total = 0;
  for (let index = 0; index < axisCount; index += 1) {
    total += (values[index] ?? 0) * (values[(index + 1) % axisCount] ?? 0);
  }
  return total / axisCount;
};

const fractionFor = (level: Level): number => LEVEL_WEIGHT[level];

const randomFrom = (values: readonly number[]): number =>
  values[Math.floor(Math.random() * values.length)] ?? values[0] ?? 0;

export type RadarRoll = { values: number[]; picks: (string | null)[] };

const authoredRungs = (axis: RadarAxis): number[] => (axis.rollLevels ?? []).map(fractionFor);

const randomExploitCap = (axis: RadarAxis): { id: string; fraction: number } | null => {
  const caps = (axis.exploitCaps ?? []).filter(cap => cap.levels.length > 0);
  const cap = caps[Math.floor(Math.random() * caps.length)];
  const level = cap?.levels[Math.floor(Math.random() * cap.levels.length)];
  return cap && level ? { id: cap.id, fraction: fractionFor(level) } : null;
};

const nonExploitRungsUpTo = (axis: RadarAxis, cap: number): number[] => {
  const rungs = authoredRungs(axis).filter(rung => rung <= cap + 1e-9);
  return axis.rollId && REQUIRED_NON_EXPLOIT_ROLL_IDS.has(axis.rollId) ? rungs : [0, ...rungs];
};

const ceilingRungUpTo = (axis: RadarAxis, cap: number): number => {
  const rungs = authoredRungs(axis).filter(rung => rung <= cap + 1e-9);
  return rungs.length > 0 ? Math.max(...rungs) : 0;
};

const NON_EXPLOIT_SIZE_FLOOR = 0.4;

const randomSubset = (indices: readonly number[], count: number): Set<number> => {
  const pool = indices.slice();
  const chosen = new Set<number>();
  while (chosen.size < count && pool.length > 0) {
    chosen.add(pool.splice(Math.floor(Math.random() * pool.length), 1)[0] ?? pool[0] ?? 0);
  }
  return chosen;
};

const AUTH_REQUIRING_ROLL_IDS: ReadonlySet<string> = new Set([
  'identity/session-management',
  'identity/browser-management',
]);
const AUTH_STRENGTH_ROLL_ID = 'identity/auth-strength';

const SIZE_PINNED_ROLL_ID = 'scale/enumerated-routes';
const REQUIRED_NON_EXPLOIT_ROLL_IDS: ReadonlySet<string> = new Set(['scale/routing-complexity']);

const axisRequiresAuth = (axis: RadarAxis): boolean =>
  (axis.isExploit && axis.requiresAuth === true) ||
  (axis.rollId !== undefined && AUTH_REQUIRING_ROLL_IDS.has(axis.rollId));

export const enforceAuthDependency = (values: number[], axes: readonly RadarAxis[]): number[] => {
  const needsAuth = axes.some((axis, index) => axisRequiresAuth(axis) && (values[index] ?? 0) > 0);
  if (!needsAuth) return values;
  const authIndex = axes.findIndex(axis => axis.rollId === AUTH_STRENGTH_ROLL_ID);
  if (authIndex < 0 || (values[authIndex] ?? 0) >= LEVEL_WEIGHT.L1) return values;
  const next = values.slice();
  next[authIndex] = LEVEL_WEIGHT.L1;
  return next;
};

export const authDependencyViolations = (values: number[], axes: readonly RadarAxis[]): string[] => {
  const authIndex = axes.findIndex(axis => axis.rollId === AUTH_STRENGTH_ROLL_ID);
  if (authIndex >= 0 && (values[authIndex] ?? 0) > 0) return [];
  return axes.filter((axis, index) => axisRequiresAuth(axis) && (values[index] ?? 0) > 0).map(axis => axis.label);
};

export const buildRadarValues = (
  axes: readonly RadarAxis[],
  litCategories: ReadonlySet<string>,
  sizeCapLevel: Level,
): RadarRoll => {
  const cap = fractionFor(sizeCapLevel);
  const nonExploitIndices = axes.flatMap((axis, index) => (axis.isExploit ? [] : [index]));
  const atSize = randomSubset(nonExploitIndices, Math.ceil(nonExploitIndices.length * NON_EXPLOIT_SIZE_FLOOR));
  const values: number[] = [];
  const picks: (string | null)[] = [];
  axes.forEach((axis, index) => {
    if (axis.isExploit) {
      const pick = axis.category && litCategories.has(axis.category) ? randomExploitCap(axis) : null;
      values.push(pick?.fraction ?? 0);
      picks.push(pick?.id ?? null);
    } else if (axis.rollId === SIZE_PINNED_ROLL_ID || atSize.has(index)) {
      values.push(ceilingRungUpTo(axis, cap));
      picks.push(null);
    } else {
      values.push(randomFrom(nonExploitRungsUpTo(axis, cap)));
      picks.push(null);
    }
  });
  return { values: enforceAuthDependency(values, axes), picks };
};

export const clampNonExploitToCap = (values: number[], axes: readonly RadarAxis[], sizeCapLevel: Level): number[] => {
  const cap = fractionFor(sizeCapLevel);
  return values.map((value, index) => {
    const axis = axes[index];
    if (!axis || axis.isExploit) return value;
    if (axis.rollId === SIZE_PINNED_ROLL_ID) return cap;
    return Math.min(value, cap);
  });
};

export const clampNonExploitToPlan = (values: number[], axes: readonly RadarAxis[], planCapLevel: Level): number[] => {
  const cap = fractionFor(planCapLevel);
  return values.map((value, index) => (axes[index]?.isExploit ? value : Math.min(value, cap)));
};

export const relightExploits = (
  prev: RadarRoll,
  axes: readonly RadarAxis[],
  litCategories: ReadonlySet<string>,
): RadarRoll => {
  const values = prev.values.slice();
  const picks = prev.picks.slice();
  axes.forEach((axis, index) => {
    if (!axis.isExploit) return;
    if (!axis.category || !litCategories.has(axis.category)) {
      values[index] = 0;
      picks[index] = null;
    } else if (!picks[index]) {
      const pick = randomExploitCap(axis);
      values[index] = pick?.fraction ?? 0;
      picks[index] = pick?.id ?? null;
    }
  });
  return { values: enforceAuthDependency(values, axes), picks };
};
