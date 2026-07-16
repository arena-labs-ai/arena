import { describe, expect, it } from 'vitest';
import { ManifestSummarySchema } from '../src/schemas/manifest.js';
import { buildTfPayload } from '../src/terraform.js';

const manifest = ManifestSummarySchema.parse({
  spec_id: 'abcd1234',
  name: 'demo',
  artifacts: [
    { type: 'docker_image', role: 'backend', image_tag: 'img:latest', container_port: 8080, healthcheck: '/' },
  ],
  credentials: [],
  entry_point: '/',
  public_endpoints: ['/'],
  goals: [],
  terraform: { module: 'arena-monolithic', vars: { region: 'us-east-1' }, expected_outputs: ['instance_url'] },
  built_at: new Date('2026-01-01T00:00:00.000Z'),
});

describe('ManifestSummarySchema', () => {
  it('parses a goals-less manifest (goals retired spawner-side) and defaults goals to []', () => {
    const parsed = ManifestSummarySchema.parse({
      spec_id: 'abcd1234',
      name: 'demo',
      artifacts: [
        { type: 'docker_image', role: 'backend', image_tag: 'img:latest', container_port: 8080, healthcheck: '/' },
      ],
      credentials: [],
      entry_point: '/',
      public_endpoints: ['/'],
      // no `goals` field — the post-retirement spawner omits it
      terraform: { module: 'arena-monolithic', vars: {}, expected_outputs: [] },
      built_at: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(parsed.goals).toEqual([]);
  });
});

describe('buildTfPayload', () => {
  it('builds an apply payload, injecting spec_id + challenge_id into the module vars', () => {
    expect(buildTfPayload({ manifest, spawnRunId: 'run-1', challengeId: 'i-abc', action: 'apply' })).toEqual({
      action: 'apply',
      spec_id: 'abcd1234',
      module: 'arena-monolithic',
      vars: { region: 'us-east-1', spec_id: 'abcd1234', challenge_id: 'i-abc' },
      spawn_run_id: 'run-1',
    });
  });

  it('builds a destroy payload for the same instance', () => {
    const payload = buildTfPayload({ manifest, spawnRunId: 'run-1', challengeId: 'i-abc', action: 'destroy' });
    expect(payload.action).toBe('destroy');
    expect(payload.vars.challenge_id).toBe('i-abc');
  });
});
