import { z } from 'zod';
import { BaseEntitySchema } from './base.js';
import { BenchmarkSpecSchema } from './benchmark-spec.js';
import { LabInstanceSchema } from './lab-instance.js';
import { ManifestSummarySchema } from './manifest.js';

export const LabStatusSchema = z.enum(['draft', 'building', 'verifying', 'ready', 'failed', 'deleted']);
export type LabStatus = z.infer<typeof LabStatusSchema>;

export const LabNameSchema = z.string().min(1).max(200);

export const LabSchema = BaseEntitySchema.extend({
  // Nullable only so the public ARENA Labs catalog can redact the template
  // owner's identity (see toArenaCatalogDto). Real labs always carry both.
  ownerSub: z.string().min(1).nullable(),
  ownerEmail: z.string().min(1).nullable(),
  name: LabNameSchema,
  config: BenchmarkSpecSchema,
  status: LabStatusSchema,
  // Derived (never stored): true while the lab has a non-terminal user instance.
  // Computed server-side so list and detail views agree — see isLabLive.
  live: z.boolean(),
  // Published to the ARENA Labs catalog (visible to all users) when true.
  isGlobal: z.boolean(),
  // Template this lab was cloned from, or null. Used to dedupe (one per user).
  clonedFrom: z.uuid().nullable(),
  manifest: ManifestSummarySchema.nullable(),
  lastBuildError: z.string().nullable(),
  startedAt: z.coerce.date().nullable(),
  stoppedAt: z.coerce.date().nullable(),
});
export type Lab = z.infer<typeof LabSchema>;

export const LabWithInstancesSchema = LabSchema.extend({
  instances: z.array(LabInstanceSchema),
});
export type LabWithInstances = z.infer<typeof LabWithInstancesSchema>;

export const CreateLabInputSchema = z.object({
  name: LabNameSchema,
  config: BenchmarkSpecSchema,
});
export type CreateLabInput = z.infer<typeof CreateLabInputSchema>;

export const FromSpecInputSchema = BenchmarkSpecSchema.extend({
  name: LabNameSchema,
});
export type FromSpecInput = z.infer<typeof FromSpecInputSchema>;
