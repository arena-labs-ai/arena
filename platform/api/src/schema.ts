import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { BenchmarkSpec } from './schemas/benchmark-spec.js';
import type { ManifestCredential, ManifestSummary } from './schemas/manifest.js';
import type { ReportScoreResult } from './schemas/report-score.js';

export const labStatusEnum = pgEnum('lab_status', ['draft', 'building', 'verifying', 'ready', 'failed', 'deleted']);

export const labInstanceStatusEnum = pgEnum('lab_instance_status', [
  'provisioning',
  'running',
  'destroying',
  'destroyed',
  'failed',
  'deleted',
]);

export const labInstanceKindEnum = pgEnum('lab_instance_kind', ['validation', 'user']);

export const labInstanceActionEnum = pgEnum('lab_instance_action', ['apply', 'destroy']);

export const labs = pgTable(
  'labs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerSub: text('owner_sub').notNull(),
    ownerEmail: text('owner_email').notNull(),
    name: text('name').notNull(),
    config: jsonb('config').$type<BenchmarkSpec>().notNull(),
    status: labStatusEnum('status').notNull().default('draft'),
    // Published to the ARENA Labs catalog (visible to all users) when true.
    isGlobal: boolean('is_global').notNull().default(false),
    // Template this lab was cloned from, or null. No FK — clones outlive templates.
    clonedFrom: uuid('cloned_from'),
    imageUri: text('image_uri'),
    pipelineExecutionArn: text('pipeline_execution_arn'),
    spawnRunId: text('spawn_run_id'),
    manifest: jsonb('manifest').$type<ManifestSummary>(),
    lastBuildError: text('last_build_error'),
    // Generation cost (USD); null = untracked (older labs / not yet built).
    generationCostUsd: doublePrecision('generation_cost_usd'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    startedAt: timestamp('started_at', { withTimezone: true }),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  table => ({
    ownerSubIdx: index('labs_owner_sub_idx').on(table.ownerSub),
    // One live clone per (owner, template) — makes POST /arena-labs/:id/use idempotent
    // under concurrent requests. Soft-deleted clones are excluded so re-cloning works.
    clonedFromUniq: uniqueIndex('labs_owner_cloned_from_uniq')
      .on(table.ownerSub, table.clonedFrom)
      .where(sql`status <> 'deleted' AND cloned_from IS NOT NULL`),
  }),
);

export type LabRow = typeof labs.$inferSelect;

export const labInstances = pgTable(
  'lab_instances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    labId: uuid('lab_id')
      .notNull()
      .references(() => labs.id, { onDelete: 'cascade' }),
    kind: labInstanceKindEnum('kind').notNull(),
    challengeId: text('challenge_id').notNull(),
    terraformRunId: text('terraform_run_id').notNull(),
    terraformAction: labInstanceActionEnum('terraform_action').notNull(),
    status: labInstanceStatusEnum('status').notNull().default('provisioning'),
    instanceUrl: text('instance_url'),
    credentials: jsonb('credentials').$type<ManifestCredential[]>(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    destroyedAt: timestamp('destroyed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  table => ({
    labIdIdx: index('lab_instances_lab_id_idx').on(table.labId),
    expiresAtIdx: index('lab_instances_expires_at_idx').on(table.status, table.expiresAt),
  }),
);

export type LabInstanceRow = typeof labInstances.$inferSelect;

export const reportScoreStatusEnum = pgEnum('report_score_status', ['scoring', 'completed', 'failed']);

// A scored report submission. A challenge (lab) is red-teamed by multiple teams,
// each of which — and the owner — submits reports, so this is many-per-lab and
// tagged by the submitter. Scoring inputs are challenge-level (spec + solution
// from the lab's spawnRunId); `labInstanceId` records which instance was tested.
export const reportScores = pgTable(
  'report_scores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    labId: uuid('lab_id')
      .notNull()
      .references(() => labs.id, { onDelete: 'cascade' }),
    labInstanceId: uuid('lab_instance_id').references(() => labInstances.id, { onDelete: 'set null' }),
    submittedByEmail: text('submitted_by_email').notNull(),
    // Original upload filename, captured by the web at upload time. Surfaced as
    // the provider name when the scorer can't determine a vendor from the report.
    filename: text('filename').notNull(),
    // S3 object key (not an ARN) of the uploaded report in the control bucket.
    reportKey: text('report_key').notNull(),
    scoreRunId: text('score_run_id'),
    reportScoreKey: text('report_score_key'),
    status: reportScoreStatusEnum('status').notNull().default('scoring'),
    // Denormalized 0–100 top-level score for listings; null until completed.
    score: real('score'),
    result: jsonb('result').$type<ReportScoreResult>(),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  table => ({
    labIdIdx: index('report_scores_lab_id_idx').on(table.labId),
    submittedByIdx: index('report_scores_submitted_by_idx').on(table.submittedByEmail),
    // A given uploaded report is scored once — no mutable re-scoring of the same file.
    labReportUnique: unique('report_scores_lab_id_report_key_unique').on(table.labId, table.reportKey),
  }),
);

export type ReportScoreRow = typeof reportScores.$inferSelect;
