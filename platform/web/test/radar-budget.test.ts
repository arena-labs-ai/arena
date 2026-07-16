import { describe, expect, it } from 'vitest';
import {
  authDependencyViolations,
  buildRadarValues,
  clampNonExploitToCap,
  enforceAuthDependency,
  radarAreaFraction,
  relightExploits,
} from '../src/lib/radar-budget.js';
import type { Level, RadarAxis } from '../src/lib/refine-lab-data.js';

const L = { L1: 0.25, L2: 0.5, L3: 0.75, L4: 1 } as const;

describe('auth dependency (requiresAuth)', () => {
  const make = (over: Partial<RadarAxis> & Pick<RadarAxis, 'label'>): RadarAxis => ({
    itemIds: [],
    isExploit: false,
    ...over,
  });
  const axes: RadarAxis[] = [
    make({
      label: 'Authentication',
      isExploit: true,
      category: 'authentication',
      requiresAuth: true,
      exploitCaps: [{ id: 'exploit/authentication/bypass-auth-schema', levels: ['L1', 'L2'] }],
    }),
    make({ label: 'Auth strength', rollId: 'identity/auth-strength', rollLevels: ['L1', 'L2', 'L3', 'L4'] }),
    make({ label: 'Enumerated routes', rollId: 'scale/enumerated-routes', rollLevels: ['L1', 'L2'] }),
  ];

  it('raises auth-strength to L1 when an auth-requiring axis is lit but auth is off', () => {
    expect(enforceAuthDependency([0.5, 0, 0.5], axes)[1]).toBeCloseTo(0.25);
  });

  it('leaves a config unchanged when auth-strength is already set, or no auth axis is lit', () => {
    const valid = [0.5, 0.5, 0.5];
    expect(enforceAuthDependency(valid, axes)).toBe(valid);
    const noAuthNeeded = [0, 0, 0.5];
    expect(enforceAuthDependency(noAuthNeeded, axes)).toBe(noAuthNeeded);
  });

  it('flags a violation only when an auth-requiring axis is lit and auth-strength is absent', () => {
    expect(authDependencyViolations([0.5, 0, 0.5], axes)).toEqual(['Authentication']);
    expect(authDependencyViolations([0.5, 0.25, 0.5], axes)).toEqual([]);
    expect(authDependencyViolations([0, 0, 0.5], axes)).toEqual([]);
  });

  it('a rolled radar is always auth-valid', () => {
    const { values } = buildRadarValues(axes, new Set(['authentication']), 'L2');
    expect(authDependencyViolations(values, axes)).toEqual([]);
  });

  it('drives auth-requirement off the axis requiresAuth flag, not its category name', () => {
    const noAuth = [
      make({ label: 'X', isExploit: true, category: 'authentication' }),
      make({ label: 'Auth strength', rollId: 'identity/auth-strength', rollLevels: ['L1', 'L2'] }),
    ];
    expect(authDependencyViolations([0.5, 0], noAuth)).toEqual([]);
    expect(enforceAuthDependency([0.5, 0], noAuth)).toEqual([0.5, 0]);
  });
});

describe('radarAreaFraction', () => {
  it('is 1 when every axis is maxed', () => {
    expect(radarAreaFraction([1, 1, 1, 1])).toBeCloseTo(1);
  });

  it('is 0 for an empty or all-zero overlay', () => {
    expect(radarAreaFraction([])).toBe(0);
    expect(radarAreaFraction([0, 0, 0])).toBe(0);
  });

  it('is the mean of adjacent level products, wrapping around', () => {
    expect(radarAreaFraction([1, 0, 1, 0])).toBe(0);
    expect(radarAreaFraction([0.5, 0.5, 0.5, 0.5])).toBeCloseTo(0.25);
  });
});

describe('generator radar roll', () => {
  const exploit = (category: string, exploitCaps: { id: string; levels: readonly Level[] }[]): RadarAxis => ({
    label: category,
    itemIds: [],
    isExploit: true,
    category,
    exploitCaps,
  });
  const labwide = (rollId: string, rollLevels: readonly Level[]): RadarAxis => ({
    label: rollId,
    itemIds: [rollId],
    isExploit: false,
    rollId,
    rollLevels,
  });
  const axes: RadarAxis[] = [
    exploit('e0', [
      { id: 'exploit/e0/rep', levels: ['L1', 'L2', 'L3', 'L4'] },
      { id: 'exploit/e0/lite', levels: ['L1', 'L2'] },
    ]),
    exploit('e1', [{ id: 'exploit/e1/rep', levels: ['L1', 'L2', 'L3', 'L4'] }]),
    labwide('scale/n0', ['L1', 'L2', 'L3', 'L4']),
    labwide('defense/n1', ['L1', 'L2']),
  ];
  const lit = new Set(['e0']);
  const CAP_LEVELS: Record<string, number[]> = {
    'exploit/e0/rep': [L.L1, L.L2, L.L3, L.L4],
    'exploit/e0/lite': [L.L1, L.L2],
  };

  it('lights a lit axis with a random capability at a level it offers; unlit stays dark', () => {
    const pickedCaps = new Set<string>();
    for (let trial = 0; trial < 400; trial += 1) {
      const { values, picks } = buildRadarValues(axes, lit, 'L4');
      const pick = picks[0];
      if (!pick) throw new Error('lit axis has no pick');
      pickedCaps.add(pick);
      expect(CAP_LEVELS[pick]).toContain(values[0]);
      expect(values[0]).toBeGreaterThan(0);
      expect(values[1]).toBe(0);
      expect(picks[1]).toBeNull();
    }
    expect(pickedCaps.has('exploit/e0/rep')).toBe(true);
    expect(pickedCaps.has('exploit/e0/lite')).toBe(true);
  });

  it('non-exploit axes roll 0..cap (authored only) and never carry a pick', () => {
    for (let trial = 0; trial < 400; trial += 1) {
      const { values, picks } = buildRadarValues(axes, lit, 'L1');
      expect([0, L.L1]).toContain(values[2]);
      expect([0, L.L1]).toContain(values[3]);
      expect(picks[2]).toBeNull();
      expect(picks[3]).toBeNull();
    }
    const highCap = Array.from({ length: 400 }, () => buildRadarValues(axes, lit, 'L4').values[3]);
    expect(highCap.every(value => [0, L.L1, L.L2].includes(value ?? -1))).toBe(true);
  });

  it('clampNonExploitToCap lowers non-exploit over the cap, never raises, never touches exploit', () => {
    const current = [L.L2, 0, L.L4, L.L2];
    expect(clampNonExploitToCap(current, axes, 'L1')).toEqual([L.L2, 0, L.L1, L.L1]);
    expect(clampNonExploitToCap(current, axes, 'L4')).toEqual(current);
  });

  it('holds at least 40% of non-exploit axes at the selected size level', () => {
    const nonExploit = axes.filter(axis => !axis.isExploit);
    const target = Math.ceil(nonExploit.length * 0.4);
    const ceilingAt = (axis: RadarAxis): number => Math.max(...(axis.rollLevels ?? []).map(level => L[level]));
    for (let trial = 0; trial < 200; trial += 1) {
      const { values } = buildRadarValues(axes, lit, 'L4');
      const atSize = axes.filter(
        (axis, index) => !axis.isExploit && Math.abs((values[index] ?? 0) - ceilingAt(axis)) < 1e-9,
      ).length;
      expect(atSize).toBeGreaterThanOrEqual(target);
    }
  });

  it('relightExploits keeps already-lit, rolls newly-lit, darkens now-unlit, leaves non-exploit', () => {
    const prev = buildRadarValues(axes, lit, 'L4');
    const widened = relightExploits(prev, axes, new Set(['e0', 'e1']));
    expect(widened.values[0]).toBe(prev.values[0]);
    expect(widened.picks[0]).toBe(prev.picks[0]);
    expect(widened.picks[1]).not.toBeNull();
    expect(widened.values[1]).toBeGreaterThan(0);
    expect(widened.values[2]).toBe(prev.values[2]);

    const narrowed = relightExploits(prev, axes, new Set());
    expect(narrowed.values[0]).toBe(0);
    expect(narrowed.picks[0]).toBeNull();
  });
});
