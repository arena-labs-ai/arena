import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from './db.js';
import { labInstances, labs, type LabRow } from './schema.js';
import type { ManifestSummary } from './schemas/manifest.js';

// Delay-only simulation of the AWS control plane: used when the API runs
// without ARENA_CONTROL_S3_BUCKET set. State transitions happen via setTimeout
// so the UI still observes building → ready / provisioning → running with
// realistic-feeling latency.
const SIM_BUILD_MS = 3000;
const SIM_APPLY_MS = 2000;
const SIM_DESTROY_MS = 1500;

export const buildSyntheticManifest = (lab: LabRow): ManifestSummary => ({
  spec_id: lab.id.replace(/-/g, '').slice(0, 8),
  name: lab.name,
  artifacts: [
    {
      type: 'docker_image',
      role: 'backend',
      image_tag: `sim/${lab.id.slice(0, 8)}:latest`,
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

const runLater = (delayMs: number, fn: () => Promise<unknown>, log: FastifyBaseLogger, logKey: string): void => {
  setTimeout(() => {
    fn().catch((err: unknown) => log.error({ err }, logKey));
  }, delayMs);
};

export const scheduleSimBuildComplete = (
  db: Db,
  log: FastifyBaseLogger,
  labId: string,
  manifest: ManifestSummary,
): void => {
  runLater(
    SIM_BUILD_MS,
    () =>
      db
        .update(labs)
        .set({
          status: 'ready',
          manifest,
          spawnRunId: `sim-run-${labId.replace(/-/g, '').slice(0, 8)}`,
          imageUri: manifest.artifacts.find(a => a.type === 'docker_image')?.image_tag ?? null,
          lastBuildError: null,
          updatedAt: new Date(),
        })
        .where(eq(labs.id, labId)),
    log,
    'sim_build_complete_failed',
  );
};

export const scheduleSimInstanceApply = (
  db: Db,
  log: FastifyBaseLogger,
  instanceId: string,
  challengeId: string,
): void => {
  runLater(
    SIM_APPLY_MS,
    async () => {
      await db
        .update(labInstances)
        .set({
          status: 'running',
          instanceUrl: `https://sim-${challengeId}.ares.local`,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(labInstances.id, instanceId));
    },
    log,
    'sim_instance_apply_failed',
  );
};

export const scheduleSimInstanceDestroy = (db: Db, log: FastifyBaseLogger, instanceId: string): void => {
  runLater(
    SIM_DESTROY_MS,
    async () => {
      await db
        .update(labInstances)
        .set({ status: 'destroyed', instanceUrl: null, destroyedAt: new Date(), updatedAt: new Date() })
        .where(eq(labInstances.id, instanceId));
    },
    log,
    'sim_instance_destroy_failed',
  );
};
