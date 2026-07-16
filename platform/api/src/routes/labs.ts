import { and, desc, eq, inArray, ne, notInArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  deletePrefix,
  generatePresignedDownloadUrl,
  getJsonFromS3IfExists,
  getTextFromS3IfExists,
  listKeys,
  type AwsClients,
} from '../aws.js';
import type { LoadedCatalog } from '../catalog.js';
import type { Config } from '../config.js';
import { ApiPrefix, SolutionSectionSchema } from '../contract.js';
import type { Db } from '../db.js';
import { scheduleLocalSpawn } from '../local-spawn.js';
import { labConfigDenial, labQuotaDenial } from '../role-policy.js';
import { labInstances, labs } from '../schema.js';
import type { BenchmarkSpec } from '../schemas/benchmark-spec.js';
import { PipelineStartResponseSchema } from '../schemas/control-plane.js';
import { isLabDeletable } from '../schemas/lab-rules.js';
import { CreateLabInputSchema, FromSpecInputSchema } from '../schemas/lab.js';
import { toLabDto, toLabWithInstancesDto } from '../serializers.js';
import { buildSyntheticManifest, scheduleSimBuildComplete } from '../simulation.js';
import { invokeLambdaOr502, LabIdParamSchema, requireAuth, sendDenial } from './helpers.js';
import { countNonDestroyedInstancesForLab, countOwnedLabs, liveLabIdSet, loadLabForUser } from './lab-queries.js';

export const registerLabRoutes = (
  instance: FastifyInstance,
  db: Db,
  config: Config,
  aws: AwsClients,
  catalog: LoadedCatalog,
): void => {
  instance.get(`${ApiPrefix}/labs`, async request => {
    const auth = requireAuth(request);
    const rows = auth.isAdmin
      ? await db.select().from(labs).where(ne(labs.status, 'deleted')).orderBy(desc(labs.createdAt))
      : await db
          .select()
          .from(labs)
          .where(and(eq(labs.ownerSub, auth.sub), ne(labs.status, 'deleted')))
          .orderBy(desc(labs.createdAt));
    const liveLabs = await liveLabIdSet(
      db,
      rows.map(row => row.id),
    );
    return rows.map(row => toLabDto(row, liveLabs.has(row.id)));
  });

  instance.get(`${ApiPrefix}/labs/:id`, async (request, reply) => {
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
    return toLabWithInstancesDto(row, instances);
  });

  // The generator writes solution.md to S3 (runs/<spawnRunId>/solution.md).
  // loadLabForUser already scopes access to the lab's owner (admins see all),
  // so any authenticated user can read the solution for a lab they can see.
  instance.get(`${ApiPrefix}/labs/:id/solution`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (!row.spawnRunId || !config.arenaControlS3Bucket) {
      return reply.code(404).send({ error: 'solution_unavailable' });
    }
    const bucket = config.arenaControlS3Bucket;
    // Prefer the structured per-feature sections (solution.json) the spawner
    // builds from the discrete solutions/<feature>.md writeups, so the UI never
    // re-parses the arbitrary-layout solution.md. Fall back to wrapping the whole
    // solution.md as one section for labs built before solution.json existed.
    type SolutionSection = { feature: string; markdown: string };
    let sections: SolutionSection[] = [];
    const structured = await getJsonFromS3IfExists(
      aws,
      bucket,
      `runs/${row.spawnRunId}/solution.json`,
      z.object({ sections: z.array(SolutionSectionSchema) }),
    );
    if (structured) {
      sections = structured.sections;
    } else {
      const markdown = await getTextFromS3IfExists(aws, bucket, `runs/${row.spawnRunId}/solution.md`);
      if (markdown === null) {
        return reply.code(404).send({ error: 'solution_unavailable' });
      }
      sections = [{ feature: '', markdown }];
    }
    // Verification screenshots (when present) live at
    // runs/<runId>/screenshots/<feature>.png — one per feature the usability
    // judge browsed. api_only labs have no UI judge, so this is usually empty.
    // Best-effort: a listing failure (e.g. ListBucket perms still rolling out)
    // must not take down the solution view, and one bad key must not drop the
    // rest — presign each independently and keep the ones that succeed.
    type SolutionScreenshot = { feature: string; url: string };
    let screenshots: SolutionScreenshot[] = [];
    try {
      const prefix = `runs/${row.spawnRunId}/screenshots/`;
      const keys = (await listKeys(aws, bucket, prefix)).filter(key => key.endsWith('.png'));
      const signed = await Promise.all(
        keys.map(async (key): Promise<SolutionScreenshot | null> => {
          try {
            return {
              feature: key.slice(prefix.length).replace(/\.png$/, ''),
              url: await generatePresignedDownloadUrl(aws, bucket, key),
            };
          } catch (err) {
            request.log.error({ err, key }, 'failed to presign solution screenshot');
            return null;
          }
        }),
      );
      screenshots = signed.filter((s): s is SolutionScreenshot => s !== null);
    } catch (err) {
      request.log.error({ err, runId: row.spawnRunId }, 'failed to list solution screenshots');
    }
    return { sections, screenshots };
  });

  const createDraftLab = async (
    request: FastifyRequest,
    reply: FastifyReply,
    input: { name: string; config: BenchmarkSpec },
  ): Promise<FastifyReply> => {
    const auth = requireAuth(request);
    if (sendDenial(reply, labQuotaDenial(auth, await countOwnedLabs(db, auth.sub)))) return reply;
    // Shape passed; now the catalog-bound invariants (exploit-tuple membership +
    // capacity for the chosen lab size) the static schema can't hold.
    const configCheck = catalog.specSchema.safeParse(input.config);
    if (!configCheck.success) {
      return reply.code(422).send({
        error: 'invalid_config',
        message: configCheck.error.issues[0]?.message ?? 'lab config is not a valid BenchmarkSpec',
      });
    }
    if (sendDenial(reply, labConfigDenial(auth, input.config))) return reply;
    const inserted = await db
      .insert(labs)
      .values({
        ownerSub: auth.sub,
        ownerEmail: auth.email,
        name: input.name,
        config: input.config,
        status: 'draft',
      })
      .returning();
    const row = inserted[0];
    if (!row) {
      throw new Error('Lab insert returned no row');
    }
    return reply.code(201).send(toLabDto(row));
  };

  instance.post(`${ApiPrefix}/labs`, async (request, reply) => {
    const body = CreateLabInputSchema.parse(request.body);
    return createDraftLab(request, reply, body);
  });

  instance.post(`${ApiPrefix}/labs/from-spec`, async (request, reply) => {
    const { name, ...config } = FromSpecInputSchema.parse(request.body);
    return createDraftLab(request, reply, { name, config });
  });

  instance.post(`${ApiPrefix}/labs/:id/build`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (row.status !== 'draft' && row.status !== 'failed') {
      return reply.code(409).send({
        error: 'lab_not_buildable',
        message: `current status: ${row.status}`,
      });
    }
    // Re-validate the stored config before starting the pipeline. Creation
    // validates it, but a clone or hand-edited JSONB could be invalid; fail fast
    // here instead of deep in the spawner.
    const configCheck = catalog.specSchema.safeParse(row.config);
    if (!configCheck.success) {
      return reply.code(422).send({
        error: 'invalid_config',
        message: configCheck.error.issues[0]?.message ?? 'lab config is not a valid BenchmarkSpec',
      });
    }
    if (sendDenial(reply, labConfigDenial(auth, configCheck.data))) return reply;
    // spec.id flows into AWS resource names (ALB caps at 32 chars; the
    // terraform module concatenates spec_id with a UUID-suffixed challenge_id).
    // Use the first 8 hex chars of the lab UUID — unique enough for in-flight
    // runs and short enough to keep `${spec_id}-${challenge_id}` under caps.
    const specId = row.id.replace(/-/g, '').slice(0, 8);

    let pipelineExecutionArn: string;
    if (config.arenaControlS3Bucket) {
      const executionName = `lab-${specId}-${Date.now().toString(36)}`;
      const pipelinePayload = {
        spec: { id: specId, name: row.name, ...row.config, user: auth.email },
        execution_name: executionName,
      };
      const pipelineResult = await invokeLambdaOr502(
        aws,
        request,
        reply,
        config.arenaPipelineStartFunction,
        pipelinePayload,
        PipelineStartResponseSchema,
        { errorCode: 'pipeline_start_failed', logKey: 'pipeline_start_failed' },
      );
      if (!pipelineResult) return reply;
      pipelineExecutionArn = pipelineResult.execution_arn;
    } else {
      // No control plane configured: simulate the pipeline locally so dev/demo
      // flows still exercise the building → ready transition.
      pipelineExecutionArn = `sim-pipeline-${specId}-${Date.now().toString(36)}`;
    }

    const updatedRow = await db.transaction(async tx => {
      // Guard the transition: only build a lab that's still draft/failed. This
      // closes a race where a concurrent soft-delete could otherwise be revived
      // by a build that read the lab before the delete committed.
      const updated = await tx
        .update(labs)
        .set({
          status: 'building',
          pipelineExecutionArn,
          spawnRunId: null,
          manifest: null,
          lastBuildError: null,
          updatedAt: new Date(),
        })
        .where(and(eq(labs.id, row.id), inArray(labs.status, ['draft', 'failed'])))
        .returning();
      const next = updated[0];
      if (!next) return null;
      // Drop any prior validation instance from a failed build before re-running.
      await tx.delete(labInstances).where(eq(labInstances.labId, row.id));
      return next;
    });

    if (!updatedRow) {
      return reply.code(409).send({ error: 'lab_not_buildable', message: 'lab is no longer buildable' });
    }

    if (!config.arenaControlS3Bucket) {
      if (config.arenaLocalSpawn) {
        scheduleLocalSpawn(db, request.log, config, updatedRow);
      } else {
        scheduleSimBuildComplete(db, request.log, updatedRow.id, buildSyntheticManifest(updatedRow));
      }
    }

    return reply.code(202).send(toLabDto(updatedRow));
  });

  instance.delete(`${ApiPrefix}/labs/:id`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const row = await loadLabForUser(db, id, auth);
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    // A build creates live infra mid-flight with no instance row to tear down through,
    // and there's no pipeline-cancel path yet — block deletion until the build settles.
    if (!isLabDeletable(row.status)) {
      return reply.code(409).send({ error: 'lab_not_deletable', message: `current status: ${row.status}` });
    }

    const countNonDestroyedInstances = await countNonDestroyedInstancesForLab(db, row.id);
    if (countNonDestroyedInstances > 0) {
      return reply.code(409).send({
        error: 'lab_has_active_instances',
        message: `destroy all instances before deleting (${countNonDestroyedInstances} active)`,
      });
    }

    // Guard the transition so a build that started after our initial check isn't
    // silently overwritten (and revived as a hidden lab).
    const updated = await db
      .update(labs)
      .set({ status: 'deleted', deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(labs.id, row.id), notInArray(labs.status, ['building', 'verifying'])))
      .returning();
    const next = updated[0];
    if (!next) {
      return reply.code(409).send({ error: 'lab_not_deletable', message: 'lab is building' });
    }

    // Best-effort: drop the lab's generated artifacts (solution.md, verification
    // screenshots, manifest, frontend tarball, spec) under runs/<runId>/ so they
    // don't accrue as orphaned S3 cost. Never fail the delete over cleanup —
    // the soft-delete is the source of truth; a leftover object is recoverable,
    // a 500 on delete is not.
    if (next.spawnRunId && config.arenaControlS3Bucket) {
      try {
        const removed = await deletePrefix(aws, config.arenaControlS3Bucket, `runs/${next.spawnRunId}/`);
        request.log.info({ labId: next.id, runId: next.spawnRunId, removed }, 'cleaned up lab S3 artifacts');
      } catch (err) {
        request.log.error({ err, labId: next.id, runId: next.spawnRunId }, 'failed to clean up lab S3 artifacts');
      }
    }

    return toLabDto(next);
  });
};
