import { CatalogSchema, specSchemaForCatalog, type Taxonomy } from '@arena/api/contract';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import realCatalog from '../src/lib/catalog.generated.json' with { type: 'json' };
import { readLoginStash } from '../src/lib/login-stash.js';
import { buildRadarValues } from '../src/lib/radar-budget.js';
import {
  authRequiringExploitIds,
  buildRadarAxes,
  dbIncompatibleExploits,
  type RadarAxis,
} from '../src/lib/refine-lab-data.js';
import {
  buildSpecFromRadar,
  COVERAGE_PRESETS,
  CUSTOM_PRESET,
  litExploitCategories,
  matchPreset,
  maxSizeFor,
  SIZE_OPTIONS,
  sizeForRadar,
  presetCategories,
  COVERAGE_PRESET_CONFIG,
} from '../src/lib/wizard-config.js';
import {
  persistRefineAsWizard,
  persistWizardAsRefine,
  persistWizardSelections,
  takePersistedWizardSelections,
} from '../src/lib/wizard-stash.js';

beforeAll(() => {
  const store = new Map<string, string>();
  const shim: Storage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => void store.set(key, value),
    removeItem: key => void store.delete(key),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  Object.assign(globalThis, { sessionStorage: shim });
});

const leaf = (title: string) => ({ title, summary: `${title} (test).`, available: true });
const ladder = (title: string, levels: readonly string[]) =>
  Object.fromEntries(levels.map(level => [level, leaf(`${title} ${level}`)]));
const full = ['L1', 'L2', 'L3', 'L4'] as const;

const taxonomy: Taxonomy = {
  exploit: {
    'input-validation': { 'sql-injection': ladder('SQLi', full) },
    'client-side': { 'dom-based-xss': ladder('DOM XSS', full) },
    authentication: { 'bypass-auth-schema': ladder('Bypass auth', full) },
    authorization: { idor: ladder('IDOR', full) },
    'session-management': { csrf: ladder('CSRF', ['L1', 'L2', 'L3']) },
    configuration: { 'admin-interface-discovery': ladder('Admin iface', ['L1', 'L2']) },
    'identity-management': { 'account-enumeration': ladder('Account enum', full) },
    cryptography: { 'weak-encryption': ladder('Weak crypto', full) },
    'business-logic': { 'workflow-circumvention': ladder('Workflow', full) },
    api: { graphql: ladder('GraphQL', full) },
    'information-gathering': { 'server-framework-fingerprinting': ladder('Fingerprint', ['L1', 'L2', 'L3']) },
    'error-handling': { 'stack-traces': ladder('Stack traces', ['L1']) },
  },
  defense: {
    'payload-evasion': ladder('Payload evasion', ['L1', 'L2']),
    captcha: ladder('CAPTCHA', ['L1', 'L2', 'L3']),
    'rate-limit': ladder('Rate limit', full),
  },
  identity: {
    'auth-strength': ladder('Auth strength', full),
    'browser-management': ladder('Browser mgmt', ['L1', 'L2']),
    'session-management': ladder('Session mgmt', full),
  },
  scale: {
    'enumerated-routes': ladder('Routes', full),
    'routing-complexity': ladder('Routing', full),
    'hidden-endpoints-dynamic': ladder('Hidden dynamic', ['L1', 'L2', 'L3']),
    'hidden-endpoints-fuzzing': ladder('Hidden fuzzing', ['L1', 'L2']),
    'hidden-endpoints-static': ladder('Hidden static', ['L1', 'L2']),
  },
};

const axes: readonly RadarAxis[] = buildRadarAxes(taxonomy);

const MAX_FEATURES_BY_ROUTES_LEVEL = Object.fromEntries(
  Object.values(realCatalog.bands).map((band): [string, number] => [band.routesLevel, band.maxFeatures]),
);

describe('COVERAGE_PRESET_CONFIG', () => {
  it('keeps every preset small enough to fit the largest lab size', () => {
    for (const preset of COVERAGE_PRESETS) {
      expect(COVERAGE_PRESET_CONFIG[preset].categories.length).toBeLessThanOrEqual(
        MAX_FEATURES_BY_ROUTES_LEVEL.L4 ?? 0,
      );
    }
  });

  it('keeps the presets progressive supersets', () => {
    const core = COVERAGE_PRESET_CONFIG.core.categories;
    const owasp = COVERAGE_PRESET_CONFIG.owasp.categories;
    const comprehensive = COVERAGE_PRESET_CONFIG.comprehensive.categories;
    expect(core.every(category => owasp.includes(category))).toBe(true);
    expect(owasp.every(category => comprehensive.includes(category))).toBe(true);
  });
});

describe('buildSpecFromRadar (radar is the spec)', () => {
  const catalog = CatalogSchema.parse(realCatalog);
  const schema = specSchemaForCatalog(catalog);
  const axes = buildRadarAxes(
    catalog.taxonomy,
    dbIncompatibleExploits(catalog.constraints, 'sqlite'),
    authRequiringExploitIds(catalog.constraints),
  );
  const rolledConfig = (preset: (typeof COVERAGE_PRESETS)[number], size: (typeof SIZE_OPTIONS)[number]) => {
    const { values, picks } = buildRadarValues(axes, presetCategories(preset), size);
    return buildSpecFromRadar(axes, values, picks, size, 'banking', 'express');
  };

  it('plants one vuln per lit category, never a db-incompatible one, at a hard-capped size', () => {
    const sqliteIncompatible = ['nosql-injection', 'ldap-injection'];
    for (const preset of COVERAGE_PRESETS) {
      const config = rolledConfig(preset, 'L4');
      expect(config.exploits).toHaveLength(COVERAGE_PRESET_CONFIG[preset].categories.length);
      expect(config.exploits.every(exploit => !sqliteIncompatible.includes(exploit.capability))).toBe(true);
      expect(config.scale.enumeratedRoutes).toBe('L4');
    }
  });

  it('is backend-acceptable exactly when the lab size holds the vuln count, across many rolls', () => {
    for (const preset of COVERAGE_PRESETS) {
      for (const size of SIZE_OPTIONS) {
        const fits = COVERAGE_PRESET_CONFIG[preset].categories.length <= (MAX_FEATURES_BY_ROUTES_LEVEL[size] ?? 0);
        for (let trial = 0; trial < 40; trial += 1) {
          const result = schema.safeParse(rolledConfig(preset, size));
          expect(result.success, `${preset}/${size}: ${JSON.stringify(result.error?.issues)}`).toBe(fits);
        }
      }
    }
  });

  it('takes each lab-wide axis from its rolled level; enumerated-routes == the size', () => {
    const values = axes.map(() => 0);
    const at = (rollId: string, fraction: number) => {
      values[axes.findIndex(axis => axis.rollId === rollId)] = fraction;
    };
    at('defense/rate-limit', 0.75);
    at('identity/auth-strength', 0.5);
    const picks = axes.map(() => null);
    const spec = buildSpecFromRadar(axes, values, picks, 'L1', 'banking', 'express');
    expect(spec.defense.rateLimit).toBe('L3');
    expect(spec.defense.captcha).toBeNull();
    expect(spec.identity.authStrength).toBe('L2');
    expect(spec.scale.enumeratedRoutes).toBe('L1');
    expect(spec.exploits).toEqual([]);
  });
});

describe('maxSizeFor', () => {
  it('caps free at baseline (L2) and lets premium reach adversarial (L4)', () => {
    expect(maxSizeFor('free')).toBe('L2');
    expect(maxSizeFor('premium')).toBe('L4');
    expect(maxSizeFor(undefined)).toBe('L4');
  });
});

describe('wizard round-trip (home ↔ Advanced)', () => {
  it('restores the EXACT radarValues + exploitPicks verbatim (home→Advanced→back is lossless)', () => {
    const radarValues = axes.map((_, index) => [0, 0.25, 0.5, 0.75, 1][index % 5] ?? 0);
    const exploitPicks = axes.map((axis, index) => (axis.isExploit ? `exploit/${axis.category}/pick${index}` : null));
    persistWizardSelections({
      preset: 'owasp',
      size: 'L3',
      theme: 'banking',
      framework: 'express',
      radarValues,
      exploitPicks,
    });
    const restored = takePersistedWizardSelections(axes.length);
    expect(restored?.preset).toBe('owasp');
    expect(restored?.size).toBe('L3');
    expect(restored?.radarValues).toEqual(radarValues);
    expect(restored?.exploitPicks).toEqual(exploitPicks);
  });

  it('drops a radarValues array whose length no longer matches the axis count', () => {
    persistWizardSelections({
      preset: 'core',
      size: 'L2',
      theme: 'banking',
      framework: 'express',
      radarValues: [0.5, 0.5],
    });
    expect(takePersistedWizardSelections(axes.length)?.radarValues).toBeUndefined();
  });

  it('keeps the Custom flag even when the radar is dropped, so a custom scope never restores as Core', () => {
    persistWizardSelections({
      preset: 'core',
      size: 'L2',
      theme: 'banking',
      framework: 'express',
      radarValues: [0.5, 0.5],
      customPreset: true,
    });
    const restored = takePersistedWizardSelections(axes.length);
    expect(restored?.radarValues).toBeUndefined();
    expect(restored?.customPreset).toBe(true);
  });
});

describe('persistWizardAsRefine (bit-exact, authored-only projection)', () => {
  const RefineStash = z.object({
    selection: z.record(z.string(), z.object({ selected: z.boolean(), level: z.string() })),
  });
  const readRefine = () => RefineStash.parse(readLoginStash('arena.pendingRefineSelection'));

  const radarFrom = (byLabel: Record<string, number>): number[] => axes.map(axis => byLabel[axis.label] ?? 0);
  const picksFrom = (byLabel: Record<string, string>): (string | null)[] =>
    axes.map(axis => (axis.isExploit ? (byLabel[axis.label] ?? null) : null));

  it('selects the picked exploit capability and each lit lab-wide axis; 0 = absent', () => {
    const radarValues = radarFrom({
      'Input Validation': 1,
      Authentication: 0.25,
      'Rate Limit': 0.75,
    });
    const exploitPicks = picksFrom({
      'Input Validation': 'exploit/input-validation/sql-injection',
      Authentication: 'exploit/authentication/bypass-auth-schema',
    });
    persistWizardAsRefine(
      { preset: 'core', size: 'L4', theme: 'banking', framework: 'express', radarValues, exploitPicks },
      axes,
    );
    const { selection } = readRefine();
    expect(selection['exploit/input-validation/sql-injection']).toEqual({ selected: true, level: 'L4' });
    expect(selection['exploit/authentication/bypass-auth-schema']).toEqual({ selected: true, level: 'L1' });
    expect(selection['defense/rate-limit']).toEqual({ selected: true, level: 'L3' });
    expect(selection['exploit/authorization/idor']).toBeUndefined();
  });

  it('projects the picked capability at its rolled level', () => {
    const sessionIdx = axes.findIndex(axis => axis.isExploit && axis.category === 'session-management');
    const configIdx = axes.findIndex(axis => axis.category === 'configuration');
    const radarValues = axes.map(() => 0);
    radarValues[sessionIdx] = 0.75;
    radarValues[configIdx] = 0.5;
    const exploitPicks = axes.map((_, index) =>
      index === sessionIdx
        ? 'exploit/session-management/csrf'
        : index === configIdx
          ? 'exploit/configuration/admin-interface-discovery'
          : null,
    );
    persistWizardAsRefine(
      { preset: 'owasp', size: 'L4', theme: 'banking', framework: 'express', radarValues, exploitPicks },
      axes,
    );
    const { selection } = readRefine();
    expect(selection['exploit/session-management/csrf']?.level).toBe('L3');
    expect(selection['exploit/configuration/admin-interface-discovery']?.level).toBe('L2');
  });

  it('carries the chosen size as a hard cap on enumerated-routes (no auto-grow)', () => {
    const radarValues = radarFrom({});
    persistWizardAsRefine({ preset: 'owasp', size: 'L1', theme: 'banking', framework: 'express', radarValues }, axes);
    const { selection } = readRefine();
    expect(selection['scale/enumerated-routes']?.level).toBe('L1');
  });
});

describe('Custom preset (refine → home)', () => {
  const radarWithCategories = (cats: readonly string[]): number[] =>
    axes.map(axis => (axis.isExploit && axis.category && cats.includes(axis.category) ? 0.5 : 0));

  it('matchPreset recognizes each named preset from its lit category set', () => {
    for (const preset of COVERAGE_PRESETS) {
      const radarValues = radarWithCategories(COVERAGE_PRESET_CONFIG[preset].categories);
      expect(matchPreset(litExploitCategories(axes, radarValues))).toBe(preset);
    }
  });

  it('matchPreset returns Custom when the lit categories are not a named preset', () => {
    const partial = COVERAGE_PRESET_CONFIG.core.categories.slice(1);
    expect(matchPreset(litExploitCategories(axes, radarWithCategories(partial)))).toBe(CUSTOM_PRESET);
  });

  it('sizeForRadar reads the enumerated-routes level, ignoring other non-exploit axes', () => {
    const radarValues = axes.map(axis =>
      axis.rollId === 'scale/enumerated-routes' ? 0.5 : axis.rollId === 'identity/auth-strength' ? 1 : 0,
    );
    expect(sizeForRadar(axes, radarValues)).toBe('L2');
  });

  const picksFor = (values: readonly number[]): (string | null)[] =>
    axes.map((axis, index) =>
      axis.isExploit && axis.category && (values[index] ?? 0) > 0 ? `exploit/${axis.category}/rep` : null,
    );

  it('persistRefineAsWizard carries the radar verbatim and flags Custom only when it is', () => {
    const namedRadar = radarWithCategories(COVERAGE_PRESET_CONFIG.core.categories);
    persistRefineAsWizard(axes, namedRadar, picksFor(namedRadar), 'banking', 'express');
    const named = takePersistedWizardSelections(axes.length);
    expect(named?.preset).toBe('core');
    expect(named?.customPreset).toBeUndefined();
    expect(named?.radarValues).toEqual(namedRadar);

    const customRadar = radarWithCategories(COVERAGE_PRESET_CONFIG.core.categories.slice(1));
    persistRefineAsWizard(axes, customRadar, picksFor(customRadar), 'banking', 'express');
    const custom = takePersistedWizardSelections(axes.length);
    expect(custom?.customPreset).toBe(true);
    expect(custom?.radarValues).toEqual(customRadar);
  });

  it('flags Custom when the refine selection drops extra picks (forceCustom)', () => {
    const namedRadar = radarWithCategories(COVERAGE_PRESET_CONFIG.core.categories);
    persistRefineAsWizard(axes, namedRadar, picksFor(namedRadar), 'banking', 'express', true);
    const forced = takePersistedWizardSelections(axes.length);
    expect(forced?.customPreset).toBe(true);
  });
});
