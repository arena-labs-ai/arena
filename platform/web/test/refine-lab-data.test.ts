import { BenchmarkSpecSchema, CatalogSchema, type Taxonomy } from '@arena/api/contract';
import { describe, expect, it } from 'vitest';
import realCatalog from '../src/lib/catalog.generated.json' with { type: 'json' };
import {
  buildRadarAxes,
  buildRefineSections,
  buildSpecFromSelection,
  buildVulnGroups,
  dbIncompatibleExploits,
  authRequiringExploitIds,
  type ItemState,
} from '../src/lib/refine-lab-data.js';

const leaf = (title: string, available = true) => ({ title, summary: `${title} (test).`, available });
const levels = (
  title: string,
  ls: readonly string[],
  available = true,
): Record<string, { title: string; summary: string; available: boolean }> =>
  Object.fromEntries(ls.map(level => [level, leaf(`${title} ${level}`, available)]));

// A small taxonomy fixture in the shape the API serves at /api/v1/catalog.
const taxonomy: Taxonomy = {
  exploit: {
    'input-validation': {
      'sql-injection': levels('SQL Injection', ['L1', 'L2', 'L3', 'L4']),
      'reflected-xss': levels('Reflected XSS', ['L1', 'L2']),
    },
    authorization: { idor: levels('IDOR', ['L1', 'L2', 'L3', 'L4']) },
  },
  defense: {
    'payload-evasion': levels('Payload evasion', ['L1', 'L2', 'L3']),
    captcha: levels('CAPTCHA', ['L1', 'L2', 'L3']),
    'rate-limit': levels('Rate limiting', ['L1', 'L2', 'L3']),
  },
  identity: {
    'auth-strength': levels('Auth strength', ['L1', 'L2', 'L3', 'L4']),
    'session-management': levels('Session management', ['L1', 'L2', 'L3']),
    'browser-management': levels('Browser management', ['L1', 'L2']),
  },
  scale: {
    'enumerated-routes': levels('Enumerated routes', ['L1', 'L2', 'L3', 'L4']),
    'routing-complexity': levels('Routing complexity', ['L1', 'L2', 'L3', 'L4']),
    'hidden-endpoints-dynamic': levels('Hidden endpoints (dynamic)', ['L1', 'L2', 'L3']),
    'hidden-endpoints-fuzzing': levels('Hidden endpoints (fuzzing)', ['L1', 'L2', 'L3']),
    'hidden-endpoints-static': levels('Hidden endpoints (static)', ['L1', 'L2', 'L3']),
  },
};

const vulnGroups = buildVulnGroups(taxonomy);
const sections = buildRefineSections(taxonomy);

describe('refine-lab catalog (derived from the taxonomy)', () => {
  it('groups exploits by WSTG category from the taxonomy', () => {
    const inputValidation = vulnGroups.find(group => group.id === 'exploit/input-validation');
    expect(inputValidation).toBeDefined();
    const ids = inputValidation?.items.map(item => item.id) ?? [];
    expect(ids).toContain('exploit/input-validation/sql-injection');
  });

  it('exposes the four sections (exploit + 3 lab-wide axes)', () => {
    expect(sections.map(s => s.id)).toEqual(['vuln-types', 'defense', 'identity', 'scale']);
  });

  it('constrains each item to the levels authored on disk', () => {
    const sqli = vulnGroups.flatMap(g => g.items).find(i => i.id === 'exploit/input-validation/sql-injection');
    expect(sqli?.levels).toEqual(['L1', 'L2', 'L3', 'L4']);
  });

  it('carries the WSTG id and link onto the vuln item, taken from any authored level', () => {
    const url = 'https://owasp.org/.../05-Testing_for_SQL_Injection';
    const groups = buildVulnGroups({
      ...taxonomy,
      exploit: {
        'input-validation': {
          'sql-injection': {
            L1: { title: 'SQLi L1', summary: 'test.', available: true },
            L2: { title: 'SQLi L2', summary: 'test.', available: true, wstg: 'WSTG-INPV-05', wstgUrl: url },
          },
        },
      },
    });
    const sqli = groups.flatMap(g => g.items).find(i => i.id === 'exploit/input-validation/sql-injection');
    expect(sqli?.wstg).toBe('WSTG-INPV-05');
    expect(sqli?.wstgUrl).toBe(url);
  });

  it('orders vulns within a category by WSTG number, not by name', () => {
    const leafWith = (wstg: string) => ({ L1: { title: wstg, summary: 'test.', available: true, wstg } });
    const groups = buildVulnGroups({
      ...taxonomy,
      exploit: {
        authentication: {
          // Deliberately not in name- or number-order on disk.
          'weak-password-policy': leafWith('WSTG-ATHN-07'),
          'bypass-auth-schema': leafWith('WSTG-ATHN-04'),
          'auth-in-alternative-channels': leafWith('WSTG-ATHN-10'),
          'credentials-over-encrypted-channel': leafWith('WSTG-ATHN-01'),
        },
        'input-validation': {
          // Sub-tests sort right after their base number (05 < 05.6 < 06).
          'sql-injection': leafWith('WSTG-INPV-05'),
          'nosql-injection': leafWith('WSTG-INPV-05.6'),
          'ldap-injection': leafWith('WSTG-INPV-06'),
          'reflected-xss': leafWith('WSTG-INPV-01'),
        },
      },
    });
    const wstgSeq = (id: string) => groups.find(g => g.id === id)?.items.map(i => i.wstg);
    expect(wstgSeq('exploit/authentication')).toEqual(['WSTG-ATHN-01', 'WSTG-ATHN-04', 'WSTG-ATHN-07', 'WSTG-ATHN-10']);
    expect(wstgSeq('exploit/input-validation')).toEqual([
      'WSTG-INPV-01',
      'WSTG-INPV-05',
      'WSTG-INPV-05.6',
      'WSTG-INPV-06',
    ]);
  });

  it('every real exploit vuln carries a WSTG id and an OWASP link (authored on the yaml)', () => {
    const { taxonomy: realTaxonomy } = CatalogSchema.parse(realCatalog);
    const items = buildVulnGroups(realTaxonomy).flatMap(group => group.items);
    expect(items.length).toBeGreaterThan(0);
    const missing = items.filter(item => !item.wstg || !item.wstgUrl?.startsWith('https://owasp.org/'));
    expect(
      missing.map(item => item.id),
      'exploit vulns missing a WSTG id/link',
    ).toEqual([]);
  });

  it('marks a capability unavailable when none of its levels are available', () => {
    const groups = buildVulnGroups({
      ...taxonomy,
      exploit: {
        authorization: {
          idor: levels('IDOR', ['L1', 'L2']),
          'unsupported-thing': levels('Unsupported thing', ['L1'], false),
        },
      },
    });
    const items = groups.flatMap(group => group.items);
    expect(items.find(item => item.id === 'exploit/authorization/idor')?.available).toBe(true);
    expect(items.find(item => item.id === 'exploit/authorization/unsupported-thing')?.available).toBe(false);
  });

  it('exposes only available rungs to the generator, so it never rolls a locked level', () => {
    const mixed = { L1: leaf('one'), L2: leaf('two'), L3: leaf('three', false), L4: leaf('four', false) };
    const axes = buildRadarAxes({
      ...taxonomy,
      exploit: { authorization: { idor: mixed } },
      defense: { ...taxonomy.defense, 'rate-limit': mixed },
    });
    const authorization = axes.find(axis => axis.category === 'authorization');
    expect(authorization?.exploitCaps).toEqual([{ id: 'exploit/authorization/idor', levels: ['L1', 'L2'] }]);
    expect(axes.find(axis => axis.rollId === 'defense/rate-limit')?.rollLevels).toEqual(['L1', 'L2']);
  });

  it('excludes db-incompatible capabilities from the generator rolls', () => {
    const excluded = dbIncompatibleExploits(
      {
        exploitResources: {
          'input-validation/nosql-injection': ['nosql_db'],
          'input-validation/sql-injection': ['sql_db'],
        },
        resourcePolicy: {
          nosql_db: { requiresAuth: false, databaseIn: ['mongodb'] },
          sql_db: { requiresAuth: false, databaseIn: ['sqlite'] },
        },
        axisRules: [],
        defenseWarnings: [],
      },
      'sqlite',
    );
    expect(excluded.has('exploit/input-validation/nosql-injection')).toBe(true);
    expect(excluded.has('exploit/input-validation/sql-injection')).toBe(false);

    const withMongo: Taxonomy = {
      ...taxonomy,
      exploit: {
        'input-validation': {
          'sql-injection': levels('SQL Injection', ['L1', 'L2']),
          'nosql-injection': levels('NoSQL Injection', ['L1', 'L2']),
        },
      },
    };
    const caps = buildRadarAxes(withMongo, excluded).find(axis => axis.category === 'input-validation')?.exploitCaps;
    expect(caps?.map(cap => cap.id)).toEqual(['exploit/input-validation/sql-injection']);
  });

  it('derives auth-requiring exploit ids from the catalog resource policy', () => {
    const constraints = {
      exploitResources: {
        'identity-management/account-enumeration': ['multi_user'],
        'input-validation/sql-injection': ['sql_db'],
      },
      resourcePolicy: {
        multi_user: { requiresAuth: true },
        sql_db: { requiresAuth: false, databaseIn: ['sqlite'] },
      },
      axisRules: [],
      defenseWarnings: [],
    };
    const requiring = authRequiringExploitIds(constraints);
    expect(requiring.has('exploit/identity-management/account-enumeration')).toBe(true);
    expect(requiring.has('exploit/input-validation/sql-injection')).toBe(false);

    const axes = buildRadarAxes(
      { ...taxonomy, exploit: { 'identity-management': { 'account-enumeration': levels('Account enum', ['L1']) } } },
      new Set(),
      requiring,
    );
    expect(axes.find(axis => axis.category === 'identity-management')?.requiresAuth).toBe(true);
    expect(axes.find(axis => axis.rollId === 'scale/enumerated-routes')?.requiresAuth).toBeFalsy();
  });

  it('builds a spec from a selection that validates against the contract', () => {
    const sqli = 'exploit/input-validation/sql-injection';
    const idor = 'exploit/authorization/idor';
    const selection: Record<string, ItemState> = {
      [sqli]: { selected: true, level: 'L2' },
      [idor]: { selected: true, level: 'L4' },
      'defense/rate-limit': { selected: true, level: 'L2' },
    };
    const spec = buildSpecFromSelection(vulnGroups, selection, { theme: 'ecommerce', backend: 'express' });

    expect(spec.exploits).toContainEqual({ category: 'input-validation', capability: 'sql-injection', level: 'L2' });
    expect(spec.exploits).toContainEqual({ category: 'authorization', capability: 'idor', level: 'L4' });
    expect(spec.defense.rateLimit).toBe('L2');
    expect(spec.scale.enumeratedRoutes).toBe('L1'); // required field defaulted when unpicked
    expect(BenchmarkSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('consumes every lab-wide catalog item, so a new axis on disk fails loudly', () => {
    // Exploit picks are dynamic (derived from the taxonomy), but the
    // defense/identity/scale axes are mapped by fixed slugs inside
    // buildSpecFromSelection. Select every lab-wide item at its strongest level,
    // then drop them one at a time: a consumed item changes the spec when
    // removed, so a capability added to the taxonomy but missing from the
    // mapping (which the UI would show yet silently drop) trips this assertion.
    const flavor = { theme: 'ecommerce', backend: 'express' } as const;
    const labwideItems = sections
      .filter(section => section.id !== 'vuln-types')
      .flatMap(section => section.groups.flatMap(group => group.items));
    const strongest: Record<string, ItemState> = Object.fromEntries(
      labwideItems.map(item => [item.id, { selected: true, level: item.levels[item.levels.length - 1] ?? 'L1' }]),
    );
    const full = buildSpecFromSelection(vulnGroups, strongest, flavor);

    for (const item of labwideItems) {
      const without = { ...strongest };
      delete without[item.id];
      expect(
        buildSpecFromSelection(vulnGroups, without, flavor),
        `'${item.id}' is silently dropped from the spec`,
      ).not.toEqual(full);
    }
  });
});
