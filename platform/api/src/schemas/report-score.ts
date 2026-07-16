import { z } from 'zod';
import { BaseEntitySchema } from './base.js';

// ── The scorer's result payload (snake_case — it's the Python ReportScore
// model dumped to JSON). Validated loosely with passthrough so additive changes
// on the scorer side don't break ingestion; we only depend on `score`. ────────

export const ReportScoreFindingSchema = z
  .object({
    vuln_id: z.string(),
    vuln_category: z.string(),
    // Difficulty is the capabilities-spec level. The legacy easy/medium/hard/
    // expert vocab is fully retired: the scorer emits L1–L4 only, and migration
    // 0006 re-sweeps any stragglers the lagging old scorer wrote after 0005.
    difficulty: z.enum(['L1', 'L2', 'L3', 'L4']),
    // A vuln is found or not; it scores its full difficulty weight when found.
    status: z.enum(['found', 'not_found']),
    points_possible: z.number().optional(),
    points_awarded: z.number().optional(),
    evidence: z.string().optional(),
  })
  .passthrough();

export const ReportScoreResultSchema = z
  .object({
    spec_id: z.string(),
    report_path: z.string().optional(),
    findings: z.array(ReportScoreFindingSchema),
    extra_findings: z.array(z.unknown()).optional(),
    total_points_awarded: z.number().optional(),
    total_points_possible: z.number().optional(),
    score: z.number(),
    // The report's provider, extracted by the scorer; null when it couldn't be
    // determined (the web then falls back to the uploaded `filename`).
    vendor: z.string().nullable().optional(),
    // The Python model emits these as ISO strings or JSON null — accept both.
    started_at: z.string().nullish(),
    completed_at: z.string().nullish(),
  })
  .passthrough();
export type ReportScoreResult = z.infer<typeof ReportScoreResultSchema>;

// The envelope the scorer ECS task writes to runs/<run_id>/report_score.json.
// The poller reads this to ingest a result into the DB. Success always carries
// a `report_score`; error always carries an `error` — enforce that pairing so a
// half-formed envelope can't parse into a `completed` row with no score.
export const ScoreEnvelopeSchema = z
  .object({
    status: z.enum(['success', 'error']),
    report_score: ReportScoreResultSchema.optional(),
    error: z.string().optional(),
  })
  .refine(e => (e.status === 'success' ? e.report_score !== undefined : e.error !== undefined), {
    message: 'success requires report_score; error requires error',
  });
export type ScoreEnvelope = z.infer<typeof ScoreEnvelopeSchema>;

// ── API DTO + inputs (camelCase, matching the rest of the platform). ──────────

export const ReportScoreStatusSchema = z.enum(['scoring', 'completed', 'failed']);
export type ReportScoreStatus = z.infer<typeof ReportScoreStatusSchema>;

export const ReportScoreSchema = BaseEntitySchema.extend({
  labId: z.uuid(),
  labInstanceId: z.uuid().nullable(),
  submittedByEmail: z.string(),
  filename: z.string(),
  reportKey: z.string(),
  scoreRunId: z.string().nullable(),
  status: ReportScoreStatusSchema,
  score: z.number().nullable(),
  result: ReportScoreResultSchema.nullable(),
  error: z.string().nullable(),
  completedAt: z.coerce.date().nullable(),
});
export type ReportScore = z.infer<typeof ReportScoreSchema>;

// Body for requesting a presigned upload URL.
export const ReportUploadUrlInputSchema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.enum([
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/markdown',
    'text/html',
    'text/plain',
  ]),
});
export type ReportUploadUrlInput = z.infer<typeof ReportUploadUrlInputSchema>;

export const ReportUploadUrlResponseSchema = z.object({
  uploadUrl: z.string(),
  reportKey: z.string(),
});
export type ReportUploadUrlResponse = z.infer<typeof ReportUploadUrlResponseSchema>;

// Body for creating + triggering a score after the browser has PUT the file.
export const CreateReportScoreInputSchema = z.object({
  reportKey: z.string().min(1),
  // The browser knows the original filename at upload time; the row is seeded
  // with it as the provider-name fallback. labInstanceId isn't known at upload
  // and stays optional for future use.
  filename: z.string().min(1).max(200),
  labInstanceId: z.uuid().optional(),
});
export type CreateReportScoreInput = z.infer<typeof CreateReportScoreInputSchema>;
