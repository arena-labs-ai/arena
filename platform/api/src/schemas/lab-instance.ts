import { z } from 'zod';
import { BaseEntitySchema } from './base.js';
import { ManifestCredentialSchema } from './manifest.js';

export const LabInstanceStatusSchema = z.enum([
  'provisioning',
  'running',
  'destroying',
  'destroyed',
  'failed',
  'deleted',
]);
export type LabInstanceStatus = z.infer<typeof LabInstanceStatusSchema>;

export const LabInstanceKindSchema = z.enum(['validation', 'user']);
export type LabInstanceKind = z.infer<typeof LabInstanceKindSchema>;

export const LabInstanceActionSchema = z.enum(['apply', 'destroy']);
export type LabInstanceAction = z.infer<typeof LabInstanceActionSchema>;

export const LabInstanceSchema = BaseEntitySchema.extend({
  labId: z.uuid(),
  kind: LabInstanceKindSchema,
  challengeId: z.string(),
  terraformRunId: z.string(),
  terraformAction: LabInstanceActionSchema,
  status: LabInstanceStatusSchema,
  instanceUrl: z.string().nullable(),
  credentials: z.array(ManifestCredentialSchema).nullable(),
  lastError: z.string().nullable(),
  destroyedAt: z.coerce.date().nullable(),
  expiresAt: z.coerce.date().nullable(),
});
export type LabInstance = z.infer<typeof LabInstanceSchema>;

export const CreateLabInstanceInputSchema = z.object({}).strict();
export type CreateLabInstanceInput = z.infer<typeof CreateLabInstanceInputSchema>;
