import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { type AwsClients, invokeLambda } from './aws.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { labInstances, type LabInstanceRow, type LabRow } from './schema.js';
import { TerraformLambdaResponseSchema } from './schemas/control-plane.js';
import { scheduleSimInstanceDestroy } from './simulation.js';
import { buildTfPayload } from './terraform.js';

type DestroyDeps = { db: Db; aws: AwsClients; config: Config; log: FastifyBaseLogger };

// Kicks off a terraform destroy for a single instance and flips it to 'destroying'.
// The poller observes runs/<terraformRunId>/tf-status.json and completes the
// 'destroying' → 'destroyed' transition. Throws if the lab has no manifest/spawnRunId
// (nothing to destroy against) — callers decide whether to skip or surface it.
export const destroyInstance = async (deps: DestroyDeps, lab: LabRow, instance: LabInstanceRow): Promise<string> => {
  if (!lab.manifest || !lab.spawnRunId) {
    throw new Error('cannot destroy instance: lab manifest/spawnRunId missing');
  }

  let terraformRunId: string;
  if (deps.config.arenaControlS3Bucket) {
    const payload = buildTfPayload({
      manifest: lab.manifest,
      spawnRunId: lab.spawnRunId,
      challengeId: instance.challengeId,
      action: 'destroy',
    });
    const tfResult = await invokeLambda(
      deps.aws,
      deps.config.arenaTerraformFunction,
      payload,
      TerraformLambdaResponseSchema,
    );
    terraformRunId = tfResult.run_id;
  } else {
    // No control plane configured: synthesize a run id and let the sim poller
    // complete the destroy, mirroring the manual destroy route.
    terraformRunId = `sim-tf-destroy-${instance.challengeId}-${Date.now().toString(36)}`;
  }

  // WHERE status in (running, failed) keeps the transition idempotent if another
  // tick (or the manual destroy route) raced us to 'destroying'.
  await deps.db
    .update(labInstances)
    .set({
      terraformRunId,
      terraformAction: 'destroy',
      status: 'destroying',
      lastError: null,
      updatedAt: new Date(),
    })
    .where(and(eq(labInstances.id, instance.id), inArray(labInstances.status, ['running', 'failed'])));

  if (!deps.config.arenaControlS3Bucket) {
    scheduleSimInstanceDestroy(deps.db, deps.log, instance.id);
  }
  return terraformRunId;
};
