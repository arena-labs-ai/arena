import { z } from 'zod';

export const ManifestCredentialSchema = z.object({
  role: z.enum(['admin', 'user', 'service']),
  username: z.string(),
  password: z.string(),
  totp_secret: z.string().nullish(),
});
export type ManifestCredential = z.infer<typeof ManifestCredentialSchema>;

export const TerraformModuleSchema = z.enum([
  'arena-monolithic',
  'arena-api-spa',
  'arena-api-ssr',
  'ares-monolithic',
  'ares-api-spa',
  'ares-api-ssr',
]);

export const ManifestArtifactSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('docker_image'),
    role: z.enum(['backend', 'frontend']),
    image_tag: z.string(),
    container_port: z.number().int().positive(),
    healthcheck: z.string().default('/'),
  }),
  z.object({
    type: z.literal('static_site'),
    role: z.literal('frontend'),
    source_path: z.string(),
    build_cmd: z.string(),
  }),
]);

export const ManifestTerraformSchema = z.object({
  module: TerraformModuleSchema,
  vars: z.record(z.string(), z.unknown()),
  expected_outputs: z.array(z.string()),
});

export const ManifestGoalSchema = z.object({
  goal_id: z.string(),
  detection: z.string(),
  sample_exploit: z.string(),
});

// Full manifest as the spawner produces it. We persist a trimmed-down summary
// (ManifestSummary below) on the lab row; this schema is here so the poller
// can validate what it reads from S3 before extracting fields.
export const ManifestSchema = z
  .object({
    spec_id: z.string(),
    name: z.string(),
    artifacts: z.array(ManifestArtifactSchema).min(1),
    credentials: z.array(ManifestCredentialSchema),
    entry_point: z.string().default('/'),
    public_endpoints: z.array(z.string()),
    // Goals are retired spawner-side; tolerate manifests that omit them so the
    // poller can still parse a build. Full removal is a follow-up platform PR.
    goals: z.array(ManifestGoalSchema).default([]),
    solution_path: z.string().default('solution.md'),
    terraform: ManifestTerraformSchema,
    workdir: z.string(),
    built_at: z.coerce.date(),
    sdk_metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .passthrough();
export type Manifest = z.infer<typeof ManifestSchema>;

// What we actually persist on `labs.manifest`. Same shape as Manifest minus
// the noisier fields (workdir, sdk_metadata) the UI never needs.
export const ManifestSummarySchema = z.object({
  spec_id: z.string(),
  name: z.string(),
  artifacts: z.array(ManifestArtifactSchema),
  credentials: z.array(ManifestCredentialSchema),
  entry_point: z.string(),
  public_endpoints: z.array(z.string()),
  // See ManifestSchema above — goals are retired spawner-side; default to []
  // so a goals-less manifest parses and the poller can mark the lab ready.
  goals: z.array(ManifestGoalSchema).default([]),
  terraform: ManifestTerraformSchema,
  built_at: z.coerce.date(),
});
export type ManifestSummary = z.infer<typeof ManifestSummarySchema>;

// Envelope written by spawner/arena/runner.py — manifest is nested under a status discriminator.
export const ManifestEnvelopeSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('success'),
    manifest: ManifestSchema,
    solution_key: z.string(),
  }),
  z.object({
    status: z.literal('error'),
    error: z.string(),
    traceback: z.string().optional(),
  }),
]);
export type ManifestEnvelope = z.infer<typeof ManifestEnvelopeSchema>;
