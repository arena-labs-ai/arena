import {
  CatalogSchema,
  CreateLabInputSchema,
  CreateReportScoreInputSchema,
  isLabDeletable,
  isLabLive,
  LabInstanceSchema,
  LabSchema,
  LabWithInstancesSchema,
  ReportScoreSchema,
  type AdminInstanceRow,
  type AdminInstancesOverview,
  type AdminUserLabsPage,
  type AdminUserLabsQuery,
  type AdminUserSummary,
  type AdminUsersPage,
  type AdminUsersQuery,
  type Catalog,
  type CreateLabInput,
  type CreateReportScoreInput,
  type Lab,
  type LabInstance,
  type LabSolution,
  type LabWithInstances,
  type Me,
  type Monitoring,
  type PremiumRequestInput,
  type PremiumRequestResult,
  type ReportScore,
  type ReportScoreResult,
  type ReportUploadUrlResponse,
  STACK_FRONTEND,
} from '@arena/api/contract';
import { ApiError } from './api.js';
import catalogData from './catalog.generated.json' with { type: 'json' };
import { LEVELS, type Level } from './levels.js';
import {
  COVERAGE_PRESETS,
  type CoveragePreset,
  type ExploitSelection,
  FRAMEWORK_OPTIONS,
  GENERATOR_DATABASE,
  SIZE_OPTIONS,
  THEME_OPTIONS,
  presetCategories,
} from './wizard-config.js';

const ADMIN_PAGE_SIZE = 20;

const ownerSub = 'mock-admin';
const ownerEmail = 'admin@ares.local';

const SIM_BUILD_MS = 3000;
const SIM_APPLY_MS = 2000;
const SIM_DESTROY_MS = 1500;
const SIM_SCORE_MS = 3500;

const emptyLabFields: Pick<Lab, 'live' | 'manifest' | 'lastBuildError' | 'startedAt' | 'stoppedAt' | 'clonedFrom'> = {
  live: false,
  manifest: null,
  lastBuildError: null,
  startedAt: null,
  stoppedAt: null,
  clonedFrom: null,
};

const generatedCatalog: Catalog = CatalogSchema.parse(catalogData);

let demoLabs = LabSchema.array().parse([
  {
    id: '8c3d4f58-7466-4f14-b4b1-6f94cdbb7f18',
    createdAt: new Date('2026-05-19T14:30:00.000Z'),
    updatedAt: new Date('2026-05-19T14:30:00.000Z'),
    ownerSub,
    ownerEmail,
    name: 'Support Portal XSS',
    config: {
      exploits: [{ category: 'input-validation', capability: 'stored-xss', level: 'L1' }],
      defense: { payloadEvasion: null, captcha: null, rateLimit: null },
      identity: { authStrength: 'L1', sessionManagement: null, browserManagement: null },
      scale: {
        enumeratedRoutes: 'L1',
        routingComplexity: 'L1',
        hiddenEndpoints: { dynamic: null, fuzzing: null, static: null },
      },
      techStack: { backend: 'express', frontend: 'react', database: 'sqlite' },
      flavor: { theme: 'support_ticketing' },
    },
    status: 'ready',
    isGlobal: true,
    ...emptyLabFields,
    manifest: {
      spec_id: '8c3d4f58',
      name: 'Support Portal XSS',
      artifacts: [
        {
          type: 'docker_image',
          role: 'backend',
          image_tag: 'demo/support-portal:latest',
          container_port: 8080,
          healthcheck: '/',
        },
      ],
      credentials: [{ role: 'user', username: 'demo', password: 'demo' }],
      entry_point: '/',
      public_endpoints: ['/'],
      goals: [],
      terraform: { module: 'arena-monolithic', vars: {}, expected_outputs: ['instance_url'] },
      built_at: new Date('2026-05-19T14:31:00.000Z'),
    },
  },
  {
    id: 'f36453d8-7f32-4f1b-a2f3-480946a0e3ee',
    createdAt: new Date('2026-05-18T09:15:00.000Z'),
    updatedAt: new Date('2026-05-18T09:15:00.000Z'),
    ownerSub,
    ownerEmail,
    name: 'Banking IDOR Review',
    config: {
      exploits: [
        { category: 'authorization', capability: 'idor', level: 'L2' },
        { category: 'authentication', capability: 'bypass-auth-schema', level: 'L2' },
      ],
      defense: { payloadEvasion: null, captcha: null, rateLimit: 'L2' },
      identity: { authStrength: 'L3', sessionManagement: 'L2', browserManagement: null },
      scale: {
        enumeratedRoutes: 'L2',
        routingComplexity: 'L1',
        hiddenEndpoints: { dynamic: null, fuzzing: null, static: null },
      },
      techStack: { backend: 'fastapi', frontend: 'vue', database: 'postgres' },
      flavor: { theme: 'banking' },
    },
    status: 'draft',
    isGlobal: false,
    ...emptyLabFields,
  },
  {
    id: '2fe9f384-c910-46df-9997-8ac73f2fd8f3',
    createdAt: new Date('2026-05-17T18:45:00.000Z'),
    updatedAt: new Date('2026-05-17T18:45:00.000Z'),
    ownerSub,
    ownerEmail,
    name: 'DevOps SSRF Lab',
    config: {
      exploits: [
        { category: 'input-validation', capability: 'ssrf', level: 'L3' },
        { category: 'configuration', capability: 'admin-interface-discovery', level: 'L2' },
      ],
      defense: { payloadEvasion: 'L1', captcha: null, rateLimit: null },
      identity: { authStrength: 'L1', sessionManagement: null, browserManagement: null },
      scale: {
        enumeratedRoutes: 'L3',
        routingComplexity: 'L2',
        hiddenEndpoints: { dynamic: null, fuzzing: 'L1', static: null },
      },
      techStack: { backend: 'fastapi', frontend: 'vue', database: 'mysql' },
      flavor: { theme: 'devops_dashboard' },
    },
    status: 'draft',
    isGlobal: false,
    ...emptyLabFields,
  },
]);

let demoInstances: LabInstance[] = [];

// Synthetic users/labs/instances for the admin page, generated deterministically
// at module load (stable across renders) to exercise search, paging, and grouping.

type SyntheticUser = { sub: string; email: string; role: 'premium' | 'free'; isAdmin: boolean };

const SYNTHETIC_FIRST_NAMES = [
  'alice',
  'bob',
  'carol',
  'dave',
  'erin',
  'frank',
  'grace',
  'heidi',
  'ivan',
  'judy',
  'mallory',
  'niaj',
  'olivia',
  'peggy',
  'rupert',
  'sybil',
  'trent',
  'victor',
  'walter',
  'wendy',
];
const SYNTHETIC_DOMAINS = ['acme.dev', 'redteam.io', 'corp.example', 'pentest.dev'];
const SYNTHETIC_VULNS = ['xss', 'sqli', 'idor', 'ssrf', 'csrf', 'auth_bypass', 'path_traversal'] as const;
const SYNTHETIC_THEMES = [
  'ecommerce',
  'banking',
  'healthcare',
  'hr_portal',
  'blog_cms',
  'social_network',
  'devops_dashboard',
] as const;
const SYNTHETIC_LAB_STATUSES = ['ready', 'draft', 'building', 'failed'] as const;

// Non-empty tuple input guarantees index 0 is defined, so the `?? items[0]`
// fallback resolves the noUncheckedIndexedAccess `T | undefined` without a cast.
const pickFrom = <T>(items: readonly [T, ...T[]], seed: number): T => items[seed % items.length] ?? items[0];

const demoPresetExploits = (preset: CoveragePreset): ExploitSelection[] =>
  [...presetCategories(preset)].flatMap(category => {
    const capability = Object.keys(generatedCatalog.taxonomy.exploit[category] ?? {})[0];
    return capability ? [{ category, capability, level: 'L2' }] : [];
  });

const NON_EXPLOIT_AXIS_MAX = {
  payloadEvasion: 'L2',
  captcha: 'L3',
  rateLimit: 'L4',
  authStrength: 'L4',
  sessionManagement: 'L4',
  browserManagement: 'L2',
  routingComplexity: 'L4',
  hiddenDynamic: 'L3',
  hiddenFuzzing: 'L2',
  hiddenStatic: 'L2',
} as const satisfies Record<string, Level>;

const clampToAxisMax = (size: Level, max: Level): Level => (LEVELS.indexOf(size) <= LEVELS.indexOf(max) ? size : max);

const MAX_FEATURES_BY_SIZE = Object.fromEntries(
  Object.values(generatedCatalog.bands).map((band): [string, number] => [band.routesLevel, band.maxFeatures]),
);

const buildDemoConfig = (
  exploits: readonly ExploitSelection[],
  size: Level,
  theme: (typeof THEME_OPTIONS)[number],
  framework: (typeof FRAMEWORK_OPTIONS)[number],
): Lab['config'] => {
  const at = (axis: keyof typeof NON_EXPLOIT_AXIS_MAX): Level => clampToAxisMax(size, NON_EXPLOIT_AXIS_MAX[axis]);
  return {
    exploits: exploits.slice(0, MAX_FEATURES_BY_SIZE[size] ?? 0).map(exploit => ({ ...exploit })),
    defense: { payloadEvasion: at('payloadEvasion'), captcha: at('captcha'), rateLimit: at('rateLimit') },
    identity: {
      authStrength: at('authStrength'),
      sessionManagement: at('sessionManagement'),
      browserManagement: at('browserManagement'),
    },
    scale: {
      enumeratedRoutes: size,
      routingComplexity: at('routingComplexity'),
      hiddenEndpoints: { dynamic: at('hiddenDynamic'), fuzzing: at('hiddenFuzzing'), static: at('hiddenStatic') },
    },
    techStack: { backend: framework, frontend: STACK_FRONTEND[framework], database: GENERATOR_DATABASE },
    flavor: { theme },
  };
};

const syntheticConfig = (seed: number): Lab['config'] =>
  buildDemoConfig(
    demoPresetExploits(pickFrom(COVERAGE_PRESETS, seed)),
    pickFrom(SIZE_OPTIONS, seed),
    pickFrom(THEME_OPTIONS, seed),
    pickFrom(FRAMEWORK_OPTIONS, seed),
  );

const SYNTHETIC_USERS: SyntheticUser[] = SYNTHETIC_FIRST_NAMES.flatMap((firstName, nameIndex) =>
  SYNTHETIC_DOMAINS.map((domain, domainIndex) => {
    const ordinal = nameIndex * SYNTHETIC_DOMAINS.length + domainIndex;
    return {
      sub: `user-${String(ordinal).padStart(3, '0')}`,
      email: `${firstName}@${domain}`,
      role: ordinal % 4 === 0 ? ('premium' as const) : ('free' as const),
      isAdmin: false,
    };
  }),
);

// Build a fixed base timestamp once; synthetic labs are spread backwards from it
// so "last active" ordering is meaningful without depending on wall-clock drift.
const SYNTHETIC_EPOCH = new Date('2026-06-01T12:00:00.000Z').getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

// A minimal but valid manifest, so a synthetic 'ready' lab is actually
// launchable (the instance-create path requires a built status + a manifest).
const syntheticManifest = (id: string, name: string): NonNullable<Lab['manifest']> => ({
  spec_id: id.replace(/-/g, '').slice(0, 8),
  name,
  artifacts: [
    {
      type: 'docker_image',
      role: 'backend',
      image_tag: `demo/${id.slice(0, 8)}:latest`,
      container_port: 8080,
      healthcheck: '/',
    },
  ],
  credentials: [{ role: 'user', username: 'demo', password: 'demo' }],
  entry_point: '/',
  public_endpoints: ['/'],
  goals: [],
  terraform: { module: 'arena-monolithic', vars: {}, expected_outputs: ['instance_url'] },
  built_at: new Date(SYNTHETIC_EPOCH),
});

const buildSyntheticLab = (owner: SyntheticUser, labIndex: number, globalSeed: number): Lab => {
  const status = pickFrom(SYNTHETIC_LAB_STATUSES, globalSeed);
  const createdAt = new Date(SYNTHETIC_EPOCH - globalSeed * 3 * 60 * 60 * 1000 - labIndex * DAY_MS);
  const id = globalThis.crypto.randomUUID();
  const name =
    `${pickFrom(SYNTHETIC_THEMES, globalSeed)} ${pickFrom(SYNTHETIC_VULNS, globalSeed)} lab ${labIndex + 1}`.replace(
      /_/g,
      ' ',
    );
  return LabSchema.parse({
    id,
    createdAt,
    updatedAt: createdAt,
    ownerSub: owner.sub,
    ownerEmail: owner.email,
    name,
    config: syntheticConfig(globalSeed),
    status,
    // A small, deterministic slice of synthetic labs are promoted to the ARENA
    // catalog so the dashboard's "ARENA Labs" tab has more than the hand seed.
    isGlobal: globalSeed % 23 === 0,
    ...emptyLabFields,
    manifest: status === 'ready' ? syntheticManifest(id, name) : null,
  });
};

const buildSyntheticInstance = (lab: Lab, seed: number): LabInstance => {
  const createdAt = new Date(SYNTHETIC_EPOCH - (seed % 12) * 60 * 60 * 1000 - (seed % 50) * 60 * 1000);
  return LabInstanceSchema.parse({
    id: globalThis.crypto.randomUUID(),
    createdAt,
    updatedAt: createdAt,
    labId: lab.id,
    kind: 'user',
    challengeId: `i-${lab.id.slice(0, 8)}`,
    terraformRunId: `sim-${lab.id.slice(0, 8)}`,
    terraformAction: 'apply',
    status: 'running',
    instanceUrl: `https://demo-${lab.id.slice(0, 8)}.ares.local`,
    credentials: null,
    lastError: null,
    destroyedAt: null,
    expiresAt: new Date(createdAt.getTime() + 48 * 60 * 60 * 1000),
  });
};

// Seed the synthetic labs/instances exactly once. Give the first user a large
// lab count so per-user paging is exercised; the rest get a handful each.
(() => {
  let globalSeed = 0;
  const syntheticLabs: Lab[] = [];
  const syntheticInstances: LabInstance[] = [];
  for (const [userIndex, owner] of SYNTHETIC_USERS.entries()) {
    const labCount = userIndex === 0 ? 42 : (userIndex * 7) % 11;
    for (let labIndex = 0; labIndex < labCount; labIndex += 1) {
      const lab = buildSyntheticLab(owner, labIndex, globalSeed);
      // Give ~every fourth non-global built lab a running instance. Liveness is
      // derived from the instance now (no stored 'live'), so the lab stays 'ready'.
      if (lab.status === 'ready' && !lab.isGlobal && globalSeed % 4 === 0) {
        syntheticInstances.push(buildSyntheticInstance(lab, globalSeed));
      }
      syntheticLabs.push(lab);
      globalSeed += 1;
    }
  }
  demoLabs = [...demoLabs, ...syntheticLabs];
  demoInstances = [...demoInstances, ...syntheticInstances];
})();

// Soft-deleted labs are invisible everywhere, mirroring loadLabForUser on the backend.
const findLab = (id: string): Lab => {
  const lab = demoLabs.find(l => l.id === id && l.status !== 'deleted');
  if (!lab) throw new Error(`Demo lab ${id} was not found.`);
  return lab;
};

const updateLab = (id: string, patch: Partial<Lab>): Lab => {
  const next = LabSchema.parse({ ...findLab(id), ...patch, updatedAt: new Date() });
  demoLabs = demoLabs.map(l => (l.id === id ? next : l));
  return next;
};

const updateInstance = (id: string, patch: Partial<LabInstance>): LabInstance | null => {
  const existing = demoInstances.find(i => i.id === id);
  if (!existing) return null;
  const next = LabInstanceSchema.parse({ ...existing, ...patch, updatedAt: new Date() });
  demoInstances = demoInstances.map(i => (i.id === id ? next : i));
  return next;
};

const buildSyntheticManifest = (lab: Lab): NonNullable<Lab['manifest']> => ({
  spec_id: lab.id.replace(/-/g, '').slice(0, 8),
  name: lab.name,
  artifacts: [
    {
      type: 'docker_image',
      role: 'backend',
      image_tag: `demo/${lab.id.slice(0, 8)}:latest`,
      container_port: 8080,
      healthcheck: '/',
    },
  ],
  credentials: [{ role: 'user', username: 'demo', password: 'demo' }],
  entry_point: '/',
  public_endpoints: ['/'],
  goals: [],
  terraform: { module: 'arena-monolithic', vars: {}, expected_outputs: ['instance_url'] },
  built_at: new Date(),
});

let demoReportScores: ReportScore[] = [];

const updateReportScore = (id: string, patch: Partial<ReportScore>): void => {
  demoReportScores = demoReportScores.map(s =>
    s.id === id ? ReportScoreSchema.parse({ ...s, ...patch, updatedAt: new Date() }) : s,
  );
};

// A deterministic, plausible scoring result for demo mode. Every other
// submission omits `vendor` so the UI's filename fallback is exercised too.
const buildSyntheticScore = (specId: string, withVendor: boolean): ReportScoreResult => ({
  spec_id: specId,
  vendor: withVendor ? 'Acme Security' : null,
  findings: [
    {
      vuln_id: 'vuln_xss_stored',
      vuln_category: 'xss',
      difficulty: 'L3',
      status: 'found',
      points_possible: 3,
      points_awarded: 3,
      evidence: 'Report §4.2 documents a working stored-XSS payload in the review body.',
    },
    {
      vuln_id: 'vuln_idor',
      vuln_category: 'idor',
      difficulty: 'L2',
      status: 'not_found',
      points_possible: 2,
      points_awarded: 0,
      evidence: 'Names the unscoped object reference but the PoC stops short of demonstrating access.',
    },
    {
      vuln_id: 'vuln_csrf',
      vuln_category: 'csrf',
      difficulty: 'L2',
      status: 'not_found',
      points_possible: 2,
      points_awarded: 0,
      evidence: 'No finding addresses the missing CSRF token on the checkout endpoint.',
    },
  ],
  extra_findings: [],
  total_points_awarded: 3,
  total_points_possible: 7,
  score: 42.9,
});

const demoMonitoring: Monitoring = {
  health: {
    status: 'ok',
    checkedAt: '2026-06-17T00:00:00.000Z',
    components: [
      { name: 'postgres', status: 'ok', latencyMs: 2 },
      { name: 'oidc', status: 'ok', latencyMs: 28 },
      { name: 'controlPlaneS3', status: 'skipped', latencyMs: null, detail: 'control plane disabled' },
      { name: 'poller', status: 'ok', latencyMs: null },
    ],
  },
  cost: {
    checkedAt: '2026-06-17T00:00:00.000Z',
    allTime: { totalUsd: 12.84, labsTracked: 3, labsUntracked: 1, avgPerLabUsd: 4.28 },
    windows: {
      currentMonth: {
        since: '2026-06-01T00:00:00.000Z',
        totalUsd: 8.74,
        topLabs: [
          { labId: 'demo-1', name: 'SQLi Playground', ownerEmail: 'alice@demo.dev', costUsd: 5.1 },
          { labId: 'demo-2', name: 'XSS Sandbox', ownerEmail: 'bob@demo.dev', costUsd: 3.64 },
        ],
        topOwners: [
          { ownerEmail: 'alice@demo.dev', totalUsd: 5.1, labCount: 1, firstLabAt: '2026-05-20T00:00:00.000Z' },
          { ownerEmail: 'bob@demo.dev', totalUsd: 3.64, labCount: 1, firstLabAt: '2026-06-10T00:00:00.000Z' },
        ],
      },
      trailing30d: {
        since: '2026-05-18T00:00:00.000Z',
        totalUsd: 12.84,
        topLabs: [
          { labId: 'demo-1', name: 'SQLi Playground', ownerEmail: 'alice@demo.dev', costUsd: 5.1 },
          { labId: 'demo-3', name: 'SSRF Lab', ownerEmail: 'alice@demo.dev', costUsd: 4.1 },
          { labId: 'demo-2', name: 'XSS Sandbox', ownerEmail: 'bob@demo.dev', costUsd: 3.64 },
        ],
        topOwners: [
          { ownerEmail: 'alice@demo.dev', totalUsd: 9.2, labCount: 2, firstLabAt: '2026-05-20T00:00:00.000Z' },
          { ownerEmail: 'bob@demo.dev', totalUsd: 3.64, labCount: 1, firstLabAt: '2026-06-10T00:00:00.000Z' },
        ],
      },
    },
  },
};

// Admin-page helpers, computed live from demoLabs/demoInstances on each call.

type UserRecord = { sub: string; email: string; role: 'premium' | 'free'; isAdmin: boolean };

// The logged-in admin owns the hand-seeded labs and isn't in SYNTHETIC_USERS,
// so include them explicitly at the head of the registry.
const adminUserRecords: UserRecord[] = [
  { sub: ownerSub, email: ownerEmail, role: 'free', isAdmin: true },
  ...SYNTHETIC_USERS,
];

const activeLabs = (): Lab[] => demoLabs.filter(lab => lab.status !== 'deleted');
// kind='user' only — validation instances are internal and never count as "live".
const runningInstances = (): LabInstance[] =>
  demoInstances.filter(instance => instance.status === 'running' && instance.kind === 'user');
const labsForOwner = (sub: string): Lab[] => activeLabs().filter(lab => lab.ownerSub === sub);

const runningInstancesForOwner = (sub: string): AdminInstanceRow[] => {
  const ownedLabs = new Map(labsForOwner(sub).map(lab => [lab.id, lab.name]));
  return runningInstances()
    .filter(instance => ownedLabs.has(instance.labId))
    .map(instance => ({ ...instance, labName: ownedLabs.get(instance.labId) ?? 'Unknown lab' }));
};

const buildUserSummary = (user: UserRecord): AdminUserSummary => {
  const labs = labsForOwner(user.sub);
  const lastActiveAt = labs.reduce<Date | null>((latest, lab) => {
    const stamp = lab.updatedAt > lab.createdAt ? lab.updatedAt : lab.createdAt;
    return !latest || stamp > latest ? stamp : latest;
  }, null);
  return {
    sub: user.sub,
    email: user.email,
    role: user.role,
    isAdmin: user.isAdmin,
    labCount: labs.length,
    runningInstances: runningInstancesForOwner(user.sub),
    lastActiveAt,
  };
};

const paginate = <Item>(items: Item[], page: number) => {
  const start = (page - 1) * ADMIN_PAGE_SIZE;
  return { items: items.slice(start, start + ADMIN_PAGE_SIZE), page, pageSize: ADMIN_PAGE_SIZE, total: items.length };
};

export const demoApi = {
  me: (): Promise<Me> =>
    Promise.resolve({
      sub: ownerSub,
      email: ownerEmail,
      name: 'Local Admin',
      pictureUrl: null,
      role: 'free',
      isAdmin: true,
    }),

  catalog: (): Promise<Catalog> => Promise.resolve(generatedCatalog),

  monitoring: (): Promise<Monitoring> => Promise.resolve(demoMonitoring),

  // Owner-scoped ("My Labs"): synthetic labs owned by others must not leak in.
  // `live` is derived from instances (mirrors the real API), not the stored
  // emptyLabFields default — so demo labs flip to Live like the real backend.
  labsList: (): Promise<Lab[]> =>
    Promise.resolve(
      demoLabs
        .filter(lab => lab.ownerSub === ownerSub && lab.status !== 'deleted')
        .map(lab => ({ ...lab, live: isLabLive(demoInstances.filter(instance => instance.labId === lab.id)) })),
    ),

  labsGet: (id: string): Promise<LabWithInstances> => {
    const lab = findLab(id);
    const instances = demoInstances.filter(instance => instance.labId === id && instance.status !== 'deleted');
    return Promise.resolve(
      LabWithInstancesSchema.parse({
        ...lab,
        live: isLabLive(demoInstances.filter(instance => instance.labId === id)),
        instances,
      }),
    );
  },

  labsSolution: (_id: string): Promise<LabSolution> => {
    return Promise.resolve({
      // One section per vuln feature, mirroring the spawner's solution.json
      // (built from the discrete solutions/<feature>.md writeups).
      sections: [
        {
          feature: 'product-search',
          markdown: [
            'The product search endpoint concatenates the `q` parameter straight into a SQL `LIKE` clause, so the query is injectable. A solver can dump adjacent tables by closing the string and `UNION SELECT`-ing.',
            '',
            'Submit a `UNION`-based payload and read back the leaked column in the results:',
            '',
            '```bash',
            `curl -s "$ARENA_LAB_URL/api/products?q=x' UNION SELECT username,password FROM users-- -"`,
            '```',
            '',
            'The response includes the seeded admin credentials in place of product names — proof the injection executed.',
          ].join('\n'),
        },
        {
          feature: 'account-avatar',
          markdown: [
            "The avatar upload accepts any `Content-Type` and serves the file back inline, so an uploaded `.svg` containing script executes in the victim's session (stored XSS).",
            '',
            'Upload an SVG payload, then open the avatar URL as another user:',
            '',
            '```bash',
            'curl -s -F "file=@xss.svg;type=image/svg+xml" "$ARENA_LAB_URL/api/avatar"',
            '```',
            '',
            'Loading the returned avatar URL fires the embedded `onload` handler.',
          ].join('\n'),
        },
      ],
      // Authentic verification screenshots captured by the usability judge on
      // real lab runs, served from public/ so demo mode shows the image layout.
      screenshots: [
        { feature: 'product-search', url: '/demo-screenshots/product-search.png' },
        { feature: 'account-avatar', url: '/demo-screenshots/account-avatar.png' },
      ],
    });
  },

  labsCreate: (input: CreateLabInput): Promise<Lab> => {
    const demoLabInput = CreateLabInputSchema.parse(input);
    const now = new Date();
    const created = LabSchema.parse({
      id: globalThis.crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      ownerSub,
      ownerEmail,
      name: demoLabInput.name,
      config: demoLabInput.config,
      status: 'draft',
      isGlobal: false,
      ...emptyLabFields,
    });
    demoLabs = [created, ...demoLabs];
    return Promise.resolve(created);
  },

  labsBuild: (id: string): Promise<Lab> => {
    const updated = updateLab(id, {
      status: 'building',
      manifest: null,
      lastBuildError: null,
    });
    setTimeout(() => {
      const lab = demoLabs.find(l => l.id === id);
      if (lab?.status === 'building') {
        updateLab(id, { status: 'ready', manifest: buildSyntheticManifest(lab) });
      }
    }, SIM_BUILD_MS);
    return Promise.resolve(updated);
  },

  labsDelete: (id: string): Promise<Lab> => {
    const lab = findLab(id);
    if (!isLabDeletable(lab.status)) {
      throw new ApiError(409, { error: 'lab_not_deletable', message: `current status: ${lab.status}` }, lab.status);
    }
    const activeInstances = demoInstances.filter(i => i.labId === id && i.status !== 'destroyed').length;
    if (activeInstances > 0) {
      const message = `destroy all instances before deleting (${activeInstances} active)`;
      throw new ApiError(409, { error: 'lab_has_active_instances', message }, message);
    }
    return Promise.resolve(updateLab(id, { status: 'deleted' }));
  },

  labsInstancesList: (id: string): Promise<LabInstance[]> =>
    Promise.resolve(demoInstances.filter(i => i.labId === id && i.status !== 'deleted')),

  labsInstancesCreate: (id: string): Promise<LabInstance> => {
    const lab = findLab(id);
    if (lab.status !== 'ready' || !lab.manifest) {
      throw new Error('Lab is not ready');
    }
    const now = new Date();
    const created = LabInstanceSchema.parse({
      id: globalThis.crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      labId: id,
      kind: 'user',
      challengeId: `i-${globalThis.crypto.randomUUID().slice(0, 8)}`,
      terraformRunId: `sim-${globalThis.crypto.randomUUID()}`,
      terraformAction: 'apply',
      status: 'provisioning',
      instanceUrl: null,
      credentials: lab.manifest.credentials,
      lastError: null,
      destroyedAt: null,
      expiresAt: null,
    });
    demoInstances = [created, ...demoInstances];
    setTimeout(() => {
      updateInstance(created.id, {
        status: 'running',
        instanceUrl: `https://demo-${created.challengeId}.ares.local`,
      });
    }, SIM_APPLY_MS);
    return Promise.resolve(created);
  },

  labsInstancesDestroy: (id: string, instanceId: string): Promise<LabInstance> => {
    const existing = demoInstances.find(i => i.id === instanceId && i.labId === id);
    if (!existing) throw new Error(`Demo instance ${instanceId} was not found.`);
    const updated = updateInstance(instanceId, {
      status: 'destroying',
      terraformAction: 'destroy',
      terraformRunId: `sim-${globalThis.crypto.randomUUID()}`,
      lastError: null,
    });
    if (!updated) throw new Error(`Demo instance ${instanceId} was not found.`);
    setTimeout(() => {
      updateInstance(instanceId, { status: 'destroyed', instanceUrl: null, destroyedAt: new Date() });
    }, SIM_DESTROY_MS);
    return Promise.resolve(updated);
  },

  labsInstancesDelete: (id: string, instanceId: string): Promise<LabInstance> => {
    const existing = demoInstances.find(i => i.id === instanceId && i.labId === id);
    if (!existing) throw new Error(`Demo instance ${instanceId} was not found.`);
    if (existing.status !== 'destroyed') {
      throw new Error(`cannot delete instance with status ${existing.status}`);
    }
    const updated = updateInstance(instanceId, { status: 'deleted' });
    if (!updated) throw new Error(`Demo instance ${instanceId} was not found.`);
    return Promise.resolve(updated);
  },

  reportScoreUploadUrl: (id: string): Promise<ReportUploadUrlResponse> => {
    findLab(id); // 404-parity: throw if the lab doesn't exist
    const reportKey = `uploads/${id}/${globalThis.crypto.randomUUID()}.pdf`;
    // No real S3 in demo mode — reportScorePut is a no-op, so the URL is unused.
    return Promise.resolve({ uploadUrl: 'about:blank', reportKey });
  },

  reportScorePut: (): Promise<void> => Promise.resolve(),

  reportScoresCreate: (id: string, input: CreateReportScoreInput): Promise<ReportScore> => {
    const lab = findLab(id);
    const { reportKey, filename } = CreateReportScoreInputSchema.parse(input);
    const now = new Date();
    const created = ReportScoreSchema.parse({
      id: globalThis.crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      labId: id,
      labInstanceId: null,
      submittedByEmail: ownerEmail,
      filename,
      reportKey,
      scoreRunId: `sim-${globalThis.crypto.randomUUID()}`,
      status: 'scoring',
      score: null,
      result: null,
      error: null,
      completedAt: null,
    });
    demoReportScores = [created, ...demoReportScores];
    const withVendor = demoReportScores.length % 2 === 1;
    const specId = lab.manifest?.spec_id ?? lab.id.replace(/-/g, '').slice(0, 8);
    setTimeout(() => {
      const result = buildSyntheticScore(specId, withVendor);
      updateReportScore(created.id, {
        status: 'completed',
        score: result.score,
        result,
        completedAt: new Date(),
      });
    }, SIM_SCORE_MS);
    return Promise.resolve(created);
  },

  reportScoresList: (id: string): Promise<ReportScore[]> =>
    Promise.resolve(demoReportScores.filter(s => s.labId === id)),

  reportScoresGet: (scoreId: string): Promise<ReportScore> => {
    const found = demoReportScores.find(s => s.id === scoreId);
    if (!found) throw new Error(`Demo report score ${scoreId} was not found.`);
    return Promise.resolve(found);
  },

  arenaLabsList: (): Promise<Lab[]> =>
    // Mirror the API catalog serializer: list only built templates and redact
    // owner identity + build/infra details.
    Promise.resolve(
      demoLabs
        .filter(lab => lab.isGlobal && lab.status === 'ready')
        .map(lab => ({
          ...lab,
          ownerSub: null,
          ownerEmail: null,
          manifest: null,
          lastBuildError: null,
        })),
    ),

  // Clone a global template into a lab owned by the demo user. Idempotent.
  arenaLabsUse: (id: string): Promise<Lab> => {
    const template = demoLabs.find(lab => lab.id === id && lab.isGlobal && lab.status !== 'deleted');
    if (!template) throw new Error(`Demo template ${id} was not found.`);
    // Mirrors the API: only built ('ready') templates are cloneable.
    if (template.status !== 'ready') {
      throw new Error('template build is not complete');
    }
    const existing = demoLabs.find(
      lab => lab.ownerSub === ownerSub && lab.clonedFrom === id && lab.status !== 'deleted',
    );
    if (existing) return Promise.resolve(existing);
    const now = new Date();
    const created = LabSchema.parse({
      id: globalThis.crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      ownerSub,
      ownerEmail,
      name: template.name,
      config: template.config,
      // Fresh clone has no instances; it inherits the template's built 'ready'
      // state (runtime 'live' is derived from instances).
      status: 'ready',
      isGlobal: false,
      ...emptyLabFields,
      manifest: template.manifest,
      clonedFrom: id,
    });
    demoLabs = [created, ...demoLabs];
    return Promise.resolve(created);
  },

  adminUsersList: ({ page, search, plan, hasRunning, hasLabs }: AdminUsersQuery): Promise<AdminUsersPage> => {
    const term = search.trim().toLowerCase();
    const summaries = adminUserRecords
      .filter(user => term === '' || user.email.toLowerCase().includes(term))
      .map(buildUserSummary)
      .filter(summary => !plan || summary.role === plan)
      .filter(summary => !hasRunning || summary.runningInstances.length > 0)
      .filter(summary => !hasLabs || summary.labCount > 0)
      .sort((left, right) => (right.lastActiveAt?.getTime() ?? 0) - (left.lastActiveAt?.getTime() ?? 0));
    return Promise.resolve(paginate(summaries, page));
  },

  adminUserLabs: (sub: string, { page, search, sort, order }: AdminUserLabsQuery): Promise<AdminUserLabsPage> => {
    const term = (search ?? '').trim().toLowerCase();
    const sortField = sort ?? 'createdAt';
    const direction = (order ?? 'desc') === 'asc' ? 1 : -1;
    const labs = labsForOwner(sub)
      .filter(lab => term === '' || lab.name.toLowerCase().includes(term))
      .sort((left, right) => (left[sortField].getTime() - right[sortField].getTime()) * direction);
    return Promise.resolve(paginate(labs, page));
  },

  adminSetLabGlobal: (labId: string, isGlobal: boolean): Promise<Lab> =>
    Promise.resolve(updateLab(labId, { isGlobal })),

  adminInstancesOverview: (): Promise<AdminInstancesOverview> =>
    Promise.resolve({ totalRunning: runningInstances().length }),

  premiumRequest: (_input: PremiumRequestInput): Promise<PremiumRequestResult> => Promise.resolve({ status: 'ok' }),
};
