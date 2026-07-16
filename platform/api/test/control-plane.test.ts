import { describe, expect, it } from 'vitest';
import { generationCostUsdFromOutput, PipelineExecutionOutputSchema } from '../src/schemas/control-plane.js';

const manifestBase = {
  spec_id: 'devflow',
  name: 'DevFlow',
  artifacts: [{ type: 'docker_image', role: 'backend', image_tag: 'ecr/devflow:abc', container_port: 8080 }],
  credentials: [{ role: 'admin', username: 'admin', password: 'pw' }],
  entry_point: '/',
  public_endpoints: ['/'],
  goals: [{ goal_id: 'g1', detection: 'd', sample_exploit: 'e' }],
  terraform: { module: 'arena-monolithic', vars: {}, expected_outputs: ['instance_url'] },
  built_at: '2026-06-16T00:00:00Z',
};

describe('generationCostUsdFromOutput', () => {
  it('reads only the spawn total from manifest.sdk_metadata (ignores the breakdown)', () => {
    const cost = generationCostUsdFromOutput({
      run: { spawn_run_id: 'devflow-abcd1234' },
      manifest: {
        status: 'success',
        body: {
          manifest: {
            ...manifestBase,
            sdk_metadata: { total_cost_usd: 2.34, total_turns: 42, stages: [{ stage: 'planner', cost_usd: 1 }] },
          },
        },
      },
    });

    expect(cost).toBe(2.34);
  });

  // null (not 0) so the poller stores NULL = untracked, never a misleading zero.
  it('returns null when the output carries no cost', () => {
    expect(generationCostUsdFromOutput({ manifest: { body: { manifest: manifestBase } } })).toBeNull();
  });

  it('returns null for malformed output instead of throwing', () => {
    expect(generationCostUsdFromOutput({ junk: true })).toBeNull();
    expect(generationCostUsdFromOutput(null)).toBeNull();
  });
});

describe('PipelineExecutionOutputSchema — manifest stays a pure summary', () => {
  // Cost lives in its own DB column; the persisted manifest must never carry it.
  it('strips sdk_metadata from the parsed manifest', () => {
    const out = PipelineExecutionOutputSchema.parse({
      manifest: { body: { manifest: { ...manifestBase, sdk_metadata: { total_cost_usd: 2.34 } } } },
    });

    const manifest = out.manifest?.body?.manifest;
    expect(manifest).toBeDefined();
    expect(Object.keys(manifest ?? {})).not.toContain('sdk_metadata');
  });

  // Backward-compat: cost-less outputs (older runs) must still parse, not fail the lab.
  it('parses an output with no cost fields without error', () => {
    const parsed = PipelineExecutionOutputSchema.safeParse({
      run: { spawn_run_id: 'devflow-abcd1234' },
      manifest: { body: { manifest: manifestBase } },
    });

    expect(parsed.success).toBe(true);
  });
});
