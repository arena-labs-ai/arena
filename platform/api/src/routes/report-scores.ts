import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { generatePresignedUploadUrl, type AwsClients } from '../aws.js';
import type { Config } from '../config.js';
import { ApiPrefix } from '../contract.js';
import type { Db } from '../db.js';
import { labInstances, labs, reportScores, type LabRow } from '../schema.js';
import { ScoreLambdaResponseSchema } from '../schemas/control-plane.js';
import { CreateReportScoreInputSchema, ReportUploadUrlInputSchema } from '../schemas/report-score.js';
import { toReportScoreDto } from '../serializers.js';
import { invokeLambdaOr502, LabIdParamSchema, ReportScoreIdParamSchema, requireAuth } from './helpers.js';

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

// Extension we store the upload under, keyed by the (pinned) content type.
const CONTENT_TYPE_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/markdown': 'md',
  'text/html': 'html',
  'text/plain': 'txt',
};

// Strictly load a lab the caller owns. There is no lab-sharing model yet, so a
// user only reaches their own labs; report-score access follows lab ownership.
// (A shared-ARENA-labs / red-team membership path is a follow-up.)
const loadOwnedLab = async (db: Db, id: string, ownerSub: string): Promise<LabRow | null> => {
  const rows = await db
    .select()
    .from(labs)
    .where(and(eq(labs.id, id), eq(labs.ownerSub, ownerSub)))
    .limit(1);
  return rows[0] ?? null;
};

// Security: an uploaded report must live under THIS lab's upload prefix, so a
// caller can't point report_key at solution.md or another lab's objects.
export const reportKeyPrefix = (labId: string): string => `uploads/${labId}/`;
export const reportKeyMatchesLab = (reportKey: string, labId: string): boolean =>
  reportKey.startsWith(reportKeyPrefix(labId)) && !reportKey.includes('..');

export const registerReportScoreRoutes = (instance: FastifyInstance, db: Db, config: Config, aws: AwsClients): void => {
  // Mint a presigned PUT so the browser uploads the report straight to S3.
  instance.post(`${ApiPrefix}/labs/:id/report-scores/upload-url`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const body = ReportUploadUrlInputSchema.parse(request.body);
    const lab = await loadOwnedLab(db, id, auth.sub);
    if (!lab) return reply.code(404).send({ error: 'not_found' });
    if (!config.arenaControlS3Bucket) return reply.code(503).send({ error: 'control_plane_disabled' });

    const ext = CONTENT_TYPE_EXT[body.contentType];
    const reportKey = `uploads/${lab.id}/${randomUUID()}.${ext}`;
    const uploadUrl = await generatePresignedUploadUrl(aws, config.arenaControlS3Bucket, reportKey, body.contentType);
    return { uploadUrl, reportKey };
  });

  // Record a submission and trigger scoring (after the browser PUT the file).
  instance.post(`${ApiPrefix}/labs/:id/report-scores`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const body = CreateReportScoreInputSchema.parse(request.body);
    const lab = await loadOwnedLab(db, id, auth.sub);
    if (!lab) return reply.code(404).send({ error: 'not_found' });
    if (!config.arenaControlS3Bucket) return reply.code(503).send({ error: 'control_plane_disabled' });
    if (!lab.spawnRunId) {
      return reply.code(409).send({ error: 'lab_not_ready', message: 'lab has no spawn run; build it first' });
    }
    if (!reportKeyMatchesLab(body.reportKey, lab.id)) {
      return reply
        .code(400)
        .send({ error: 'invalid_report_key', message: `report_key must start with ${reportKeyPrefix(lab.id)}` });
    }
    // A supplied instance id must belong to THIS lab (the FK alone allows any
    // lab's instance id to be attached).
    if (body.labInstanceId) {
      const inst = await db
        .select({ id: labInstances.id })
        .from(labInstances)
        .where(and(eq(labInstances.id, body.labInstanceId), eq(labInstances.labId, lab.id)))
        .limit(1);
      if (!inst[0]) return reply.code(400).send({ error: 'invalid_lab_instance' });
    }

    // Reserve the row BEFORE triggering the scorer: if the insert fails, no
    // scorer runs, so a completed run is never orphaned without a row for the
    // poller. The unique(lab_id, report_key) constraint also makes re-scoring
    // the same upload a 409 rather than a duplicate.
    let row;
    try {
      const inserted = await db
        .insert(reportScores)
        .values({
          labId: lab.id,
          labInstanceId: body.labInstanceId ?? null,
          submittedByEmail: auth.email,
          filename: body.filename,
          reportKey: body.reportKey,
          status: 'scoring',
        })
        .returning();
      row = inserted[0];
    } catch (err) {
      if (isUniqueViolation(err)) return reply.code(409).send({ error: 'already_scored' });
      throw err;
    }
    if (!row) throw new Error('report_scores insert returned no row');

    const specId = lab.manifest?.spec_id ?? lab.id.replace(/-/g, '').slice(0, 8);

    // Any failure AFTER the row is reserved must not leave it stuck 'scoring' —
    // the unique(lab_id, report_key) constraint would then block a resubmit.
    const markFailed = () =>
      db
        .update(reportScores)
        .set({ status: 'failed', error: 'score_start_failed', updatedAt: new Date() })
        .where(eq(reportScores.id, row.id))
        .catch(e => request.log.error({ err: String(e) }, 'report_score_mark_failed_failed'));

    try {
      const result = await invokeLambdaOr502(
        aws,
        request,
        reply,
        config.arenaScoreFunction,
        {
          spec_id: specId,
          spec_key: `runs/${lab.spawnRunId}/spec.json`,
          solution_key: `runs/${lab.spawnRunId}/solution.md`,
          report_key: body.reportKey,
        },
        ScoreLambdaResponseSchema,
        { errorCode: 'score_start_failed', logKey: 'score_lambda_failed' },
      );
      if (!result) {
        // Lambda invocation failed (helper already sent 502).
        await markFailed();
        return reply;
      }
      const updated = await db
        .update(reportScores)
        .set({ scoreRunId: result.run_id, reportScoreKey: result.report_score_key, updatedAt: new Date() })
        .where(eq(reportScores.id, row.id))
        .returning();
      return reply.code(202).send(toReportScoreDto(updated[0] ?? row));
    } catch (err) {
      // Response-validation / AWS / DB-update error after the reserve.
      await markFailed();
      throw err;
    }
  });

  // List submissions for a lab the caller owns.
  instance.get(`${ApiPrefix}/labs/:id/report-scores`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = LabIdParamSchema.parse(request.params);
    const lab = await loadOwnedLab(db, id, auth.sub);
    if (!lab) return reply.code(404).send({ error: 'not_found' });

    const rows = await db
      .select()
      .from(reportScores)
      .where(eq(reportScores.labId, lab.id))
      .orderBy(desc(reportScores.createdAt));
    return rows.map(toReportScoreDto);
  });

  // A single submission, visible only to the owner of its lab (404 otherwise —
  // never leak existence to a non-owner).
  instance.get(`${ApiPrefix}/report-scores/:id`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = ReportScoreIdParamSchema.parse(request.params);
    const rows = await db.select().from(reportScores).where(eq(reportScores.id, id)).limit(1);
    const row = rows[0];
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const lab = await loadOwnedLab(db, row.labId, auth.sub);
    if (!lab) return reply.code(404).send({ error: 'not_found' });
    return toReportScoreDto(row);
  });
};
