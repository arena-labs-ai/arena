import { describe, expect, it } from 'vitest';
import type { LabInstanceRow, LabRow } from '../src/schema.js';
import { BenchmarkSpecSchema } from '../src/schemas/benchmark-spec.js';
import { ManifestSummarySchema } from '../src/schemas/manifest.js';
import { toArenaCatalogDto, toLabDto, toLabInstanceDto, toLabWithInstancesDto } from '../src/serializers.js';

const leaks = (value: unknown): boolean => {
  const json = JSON.stringify(value);
  return /\d{12}/.test(json) || /arn:aws:/.test(json) || /dkr\.ecr/.test(json);
};

const config = BenchmarkSpecSchema.parse({
  exploits: [{ category: 'input-validation', capability: 'sql-injection', level: 'L1' }],
  defense: { payloadEvasion: null, captcha: null, rateLimit: null },
  identity: { authStrength: 'L1', sessionManagement: null, browserManagement: null },
  scale: {
    enumeratedRoutes: 'L1',
    routingComplexity: 'L1',
    hiddenEndpoints: { dynamic: null, fuzzing: null, static: null },
  },
  techStack: { backend: 'express', frontend: 'react', database: 'postgres' },
  flavor: { theme: 'banking' },
});

const manifest = ManifestSummarySchema.parse({
  spec_id: 'abcd1234',
  name: 'demo',
  artifacts: [
    {
      type: 'docker_image',
      role: 'backend',
      image_tag: '123456789012.dkr.ecr.us-east-1.amazonaws.com/labs/sqli:abc',
      container_port: 8080,
      healthcheck: '/',
    },
  ],
  credentials: [{ role: 'admin', username: 'root', password: 'hunter2' }],
  entry_point: '/',
  public_endpoints: ['/'],
  goals: [],
  terraform: {
    module: 'arena-monolithic',
    vars: { region: 'us-east-1', account_id: '123456789012', role_arn: 'arn:aws:iam::123456789012:role/lab' },
    expected_outputs: ['instance_url'],
  },
  built_at: new Date('2026-01-01T00:00:00.000Z'),
});

// A template row with every owner/build/infra field populated, so the catalog
// serializer's redaction is provable rather than assumed.
const templateRow: LabRow = {
  id: '11111111-1111-1111-1111-1111111111ab',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  ownerSub: 'keycloak-sub-of-admin',
  ownerEmail: 'admin@example.com',
  name: 'SQLi Playground',
  config,
  status: 'ready',
  isGlobal: true,
  clonedFrom: null,
  imageUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/labs/sqli:abc',
  pipelineExecutionArn: 'arn:aws:codepipeline:us-east-1:123456789012:execution/x',
  spawnRunId: 'spawn-run-9000',
  manifest,
  lastBuildError: 'terraform module foo failed',
  generationCostUsd: 4.2,
  startedAt: null,
  stoppedAt: null,
  deletedAt: null,
};

describe('toArenaCatalogDto', () => {
  it('redacts owner identity and all build/infra details', () => {
    const dto = toArenaCatalogDto(templateRow);
    for (const field of ['ownerSub', 'ownerEmail', 'manifest', 'lastBuildError'] as const) {
      expect(dto[field], `${field} must be redacted`).toBeNull();
    }
  });

  it('preserves the fields the catalog UI needs', () => {
    const dto = toArenaCatalogDto(templateRow);
    expect(dto.id).toBe(templateRow.id);
    expect(dto.name).toBe(templateRow.name);
    expect(dto.config).toBe(templateRow.config);
    expect(dto.status).toBe('ready');
    expect(dto.isGlobal).toBe(true);
  });
});

const instanceRow = (overrides: Partial<LabInstanceRow>): LabInstanceRow => ({
  id: '22222222-2222-2222-2222-2222222222cd',
  labId: templateRow.id,
  kind: 'user',
  challengeId: 'challenge-1',
  terraformRunId: 'tf-run-1',
  terraformAction: 'apply',
  status: 'running',
  instanceUrl: 'https://example.test',
  credentials: null,
  lastError: null,
  createdAt: new Date('2026-01-03T00:00:00Z'),
  updatedAt: new Date('2026-01-03T00:00:00Z'),
  destroyedAt: null,
  expiresAt: null,
  ...overrides,
});

describe('toLabDto account-id redaction', () => {
  it('leaks no account id, ARN, or ECR URI', () => {
    expect(leaks(toLabDto(templateRow))).toBe(false);
  });

  it('keeps the functional manifest fields the UI needs', () => {
    const dto = toLabDto(templateRow);
    const artifact = dto.manifest?.artifacts[0];
    expect(artifact?.type).toBe('docker_image');
    expect(artifact?.type === 'docker_image' && artifact.container_port).toBe(8080);
    expect(artifact?.type === 'docker_image' && artifact.image_tag).toBe('');
    expect(dto.manifest?.credentials[0]?.username).toBe('root');
  });

  it('replaces a populated build error with a generic, non-null message', () => {
    const dto = toLabDto({ ...templateRow, lastBuildError: 'arn:aws:states:us-east-1:123456789012:execution/x' });
    expect(dto.lastBuildError).not.toBeNull();
    expect(dto.lastBuildError).not.toContain('123456789012');
  });

  it('keeps a null build error null', () => {
    expect(toLabDto({ ...templateRow, lastBuildError: null }).lastBuildError).toBeNull();
  });
});

describe('toLabInstanceDto account-id redaction', () => {
  it('leaks no account id but keeps the lab URL and credentials', () => {
    const dto = toLabInstanceDto(
      instanceRow({
        instanceUrl: 'https://abc.execute-api.us-east-1.amazonaws.com/',
        credentials: [{ role: 'user', username: 'player', password: 'pw' }],
        lastError: 'terraform error: role arn:aws:iam::123456789012:role/lab denied',
      }),
    );
    expect(leaks(dto)).toBe(false);
    expect(dto.instanceUrl).toBe('https://abc.execute-api.us-east-1.amazonaws.com/');
    expect(dto.credentials?.[0]?.username).toBe('player');
    expect(dto.lastError).not.toBeNull();
  });
});

describe('toLabWithInstancesDto live derivation', () => {
  it('is live with a non-terminal user instance', () => {
    expect(toLabWithInstancesDto(templateRow, [instanceRow({ status: 'running' })]).live).toBe(true);
  });

  it('is not live with no instances, or only terminal/validation ones', () => {
    expect(toLabWithInstancesDto(templateRow, []).live).toBe(false);
    expect(toLabWithInstancesDto(templateRow, [instanceRow({ status: 'destroyed' })]).live).toBe(false);
    expect(toLabWithInstancesDto(templateRow, [instanceRow({ kind: 'validation' })]).live).toBe(false);
  });
});
