import { z } from 'zod';
import { ManifestCredentialSchema, ManifestSummarySchema } from './manifest.js';

export const PipelineStartResponseSchema = z.object({
  execution_arn: z.string(),
  execution_name: z.string(),
  start_date: z.string(),
});
export type PipelineStartResponse = z.infer<typeof PipelineStartResponseSchema>;

export const TerraformLambdaResponseSchema = z.object({
  run_id: z.string(),
  task_arn: z.string(),
  tf_output_key: z.string(),
});
export type TerraformLambdaResponse = z.infer<typeof TerraformLambdaResponseSchema>;

export const ScoreLambdaResponseSchema = z.object({
  run_id: z.string(),
  task_arn: z.string(),
  report_score_key: z.string(),
});
export type ScoreLambdaResponse = z.infer<typeof ScoreLambdaResponseSchema>;

export const TfStatusSchema = z.object({
  status: z.enum(['success', 'error']),
  exit_code: z.number().int().optional(),
  action: z.string().optional(),
  error: z.string().optional(),
});
export type TfStatus = z.infer<typeof TfStatusSchema>;

const TfOutputValueSchema = <T extends z.ZodTypeAny>(inner: T) =>
  z.object({ value: inner, type: z.unknown().optional(), sensitive: z.boolean().optional() });

export const TfOutputsSchema = z
  .object({
    instance_url: TfOutputValueSchema(z.string()).optional(),
    demo_credentials: TfOutputValueSchema(z.array(ManifestCredentialSchema)).optional(),
  })
  .passthrough();
export type TfOutputs = z.infer<typeof TfOutputsSchema>;

export const PipelineExecutionOutputSchema = z
  .object({
    run: z.object({ spawn_run_id: z.string() }).partial().optional(),
    run_tf: z.object({ tf_run_id: z.string() }).partial().optional(),
    manifest: z
      .object({
        body: z.object({ manifest: ManifestSummarySchema }).partial().passthrough().optional(),
      })
      .passthrough()
      .optional(),
    tf_outputs: z.object({ body: TfOutputsSchema.optional() }).passthrough().optional(),
  })
  .passthrough();
export type PipelineExecutionOutput = z.infer<typeof PipelineExecutionOutputSchema>;

const GenerationCostOutputSchema = z.object({
  manifest: z
    .object({
      body: z
        .object({
          manifest: z
            .object({ sdk_metadata: z.object({ total_cost_usd: z.number() }).partial().optional() })
            .passthrough(),
        })
        .partial()
        .passthrough()
        .optional(),
    })
    .passthrough()
    .optional(),
});

export const generationCostUsdFromOutput = (output: unknown): number | null => {
  const parsed = GenerationCostOutputSchema.safeParse(output);
  return parsed.success ? (parsed.data.manifest?.body?.manifest?.sdk_metadata?.total_cost_usd ?? null) : null;
};
