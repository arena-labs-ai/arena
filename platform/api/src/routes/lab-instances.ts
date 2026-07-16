import { randomBytes } from 'node:crypto';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { ecrImageExists, type AwsClients } from '../aws.js';
import type { Config } from '../config.js';
import { ApiPrefix } from '../contract.js';
import type { Db } from '../db.js';
import { computeUserLabInstanceExpiry } from '../lab-instance-expiry.js';
import { canRunInParallel } from '../role-policy.js';
import { labInstances } from '../schema.js';
import { TerraformLambdaResponseSchema } from '../schemas/control-plane.js';
import { isDestroyableLabInstanceStatus, isLabInstanceSoftDeletable } from '../schemas/lab-rules.js';
import { toLabInstanceDto } from '../serializers.js';
import { scheduleSimInstanceApply, scheduleSimInstanceDestroy } from '../simulation.js';
import { buildTfPayload } from '../terraform.js';
import { invokeLambdaOr502, LabIdParamSchema, LabInstanceParamSchema, requireAuth } from './helpers.js';
import { countRunningUserInstancesByOwner, loadLabForUser } from './lab-queries.js';

export const registerLabInstanceRoutes = (instance: FastifyInstance, db: Db, config: Config, aws: AwsClients): void => {
  instance.get(`${ApiPrefix}/labs/:id/instances`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    const instances = await db
      .select()
      .from(labInstances)
      .where(and(eq(labInstances.labId, row.id), ne(labInstances.status, 'deleted')))
      .orderBy(desc(labInstances.createdAt));
    return instances.map(toLabInstanceDto);
  });

  instance.post(`${ApiPrefix}/labs/:id/instances`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (row.status !== 'ready') {
      return reply.code(409).send({ error: 'lab_not_ready', message: `current status: ${row.status}` });
    }
    if (!row.manifest || !row.spawnRunId) {
      return reply.code(409).send({ error: 'manifest_missing' });
    }
    const { manifest, spawnRunId } = row;

    // A retention-expired image would otherwise surface as the generic redacted
    // apply failure. Advisory: an ECR fault (throttle, IAM) never blocks spawning.
    if (config.arenaControlS3Bucket && row.imageUri) {
      let imageExists = true;
      try {
        imageExists = await ecrImageExists(aws, row.imageUri);
      } catch (err) {
        request.log.warn({ labId: row.id, err }, 'image_expiry_precheck_failed');
      }
      if (!imageExists) {
        return reply.code(409).send({
          error: 'lab_image_expired',
          message: 'This lab’s image has expired and was removed by retention. Rebuild the lab to spawn instances.',
        });
      }
    }

    // Quota check + Terraform kickoff + insert run in one transaction guarded by a per-owner
    // advisory lock, so concurrent spawns for the same user serialize and can't each pass an
    // under-limit count before either's row is committed (TOCTOU). The lock is held only across
    // the fast run-initiating Lambda call and auto-releases when the transaction ends.
    const result = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${auth.sub}))`);

      const decision = canRunInParallel(auth, await countRunningUserInstancesByOwner(tx, auth.sub));
      if (!decision.allowed) {
        return { kind: 'denied' as const, limit: decision.limit, current: decision.current, reason: decision.reason };
      }

      const challengeId = `i-${randomBytes(4).toString('hex')}`;

      let terraformRunId: string;
      if (config.arenaControlS3Bucket) {
        const tfPayload = buildTfPayload({ manifest, spawnRunId, challengeId, action: 'apply' });
        const tfResult = await invokeLambdaOr502(
          aws,
          request,
          reply,
          config.arenaTerraformFunction,
          tfPayload,
          TerraformLambdaResponseSchema,
          { errorCode: 'terraform_apply_failed', logKey: 'terraform_apply_failed' },
        );
        if (!tfResult) return { kind: 'tf_failed' as const };
        terraformRunId = tfResult.run_id;
      } else {
        terraformRunId = `sim-tf-${challengeId}-${Date.now().toString(36)}`;
      }

      const inserted = await tx
        .insert(labInstances)
        .values({
          labId: row.id,
          kind: 'user',
          challengeId,
          terraformRunId,
          terraformAction: 'apply',
          status: 'provisioning',
          credentials: manifest.credentials,
          expiresAt: computeUserLabInstanceExpiry(auth, new Date()),
        })
        .returning();
      const instanceRow = inserted[0];
      if (!instanceRow) {
        throw new Error('Lab instance insert returned no row');
      }
      return { kind: 'ok' as const, instanceRow, challengeId };
    });

    if (result.kind === 'denied') {
      return reply.code(403).send({
        error: result.reason,
        message: `parallel limit reached (${result.current}/${result.limit})`,
        details: { limit: result.limit, current: result.current },
      });
    }
    // invokeLambdaOr502 already wrote the error response before we bailed.
    if (result.kind === 'tf_failed') {
      return reply;
    }

    if (!config.arenaControlS3Bucket) {
      scheduleSimInstanceApply(db, request.log, result.instanceRow.id, result.challengeId);
    }

    return reply.code(202).send(toLabInstanceDto(result.instanceRow));
  });

  instance.delete(`${ApiPrefix}/labs/:id/instances/:instanceId`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id, instanceId } = LabInstanceParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (!row.manifest || !row.spawnRunId) {
      return reply.code(409).send({ error: 'manifest_missing' });
    }
    const existingRows = await db
      .select()
      .from(labInstances)
      .where(and(eq(labInstances.id, instanceId), eq(labInstances.labId, row.id)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (!isDestroyableLabInstanceStatus(existing.status)) {
      return reply.code(409).send({
        error: 'instance_not_destroyable',
        message: `current status: ${existing.status}`,
      });
    }

    let terraformRunId: string;
    if (config.arenaControlS3Bucket) {
      const tfPayload = buildTfPayload({
        manifest: row.manifest,
        spawnRunId: row.spawnRunId,
        challengeId: existing.challengeId,
        action: 'destroy',
      });
      const tfResult = await invokeLambdaOr502(
        aws,
        request,
        reply,
        config.arenaTerraformFunction,
        tfPayload,
        TerraformLambdaResponseSchema,
        { errorCode: 'terraform_destroy_failed', logKey: 'terraform_destroy_failed' },
      );
      if (!tfResult) return reply;
      terraformRunId = tfResult.run_id;
    } else {
      terraformRunId = `sim-tf-destroy-${existing.challengeId}-${Date.now().toString(36)}`;
    }

    const updated = await db
      .update(labInstances)
      .set({
        terraformRunId,
        terraformAction: 'destroy',
        status: 'destroying',
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(labInstances.id, existing.id))
      .returning();
    const updatedRow = updated[0];
    if (!updatedRow) {
      throw new Error('Lab instance update returned no row');
    }

    if (!config.arenaControlS3Bucket) {
      scheduleSimInstanceDestroy(db, request.log, updatedRow.id);
    }

    return reply.code(202).send(toLabInstanceDto(updatedRow));
  });

  // Soft-delete (hide) a torn-down instance. Pure DB state change — no terraform,
  // no manifest needed: a 'destroyed' instance has no infra left. The row is kept
  // (report_scores reference it via a set-null FK) and filtered out of the reads.
  instance.post(`${ApiPrefix}/labs/:id/instances/:instanceId/delete`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id, instanceId } = LabInstanceParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    const existingRows = await db
      .select()
      .from(labInstances)
      .where(and(eq(labInstances.id, instanceId), eq(labInstances.labId, row.id)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (!isLabInstanceSoftDeletable(existing.status)) {
      return reply.code(409).send({
        error: 'instance_not_deletable',
        message: `current status: ${existing.status}`,
      });
    }

    const updated = await db
      .update(labInstances)
      .set({ status: 'deleted', updatedAt: new Date() })
      .where(eq(labInstances.id, existing.id))
      .returning();
    const updatedRow = updated[0];
    if (!updatedRow) {
      throw new Error('Lab instance update returned no row');
    }

    return reply.code(200).send(toLabInstanceDto(updatedRow));
  });
};
