import { z } from 'zod';
import {
  AdminInstancesOverviewSchema,
  AdminUserLabsPageSchema,
  AdminUsersPageSchema,
  SetGlobalInputSchema,
} from './schemas/admin.js';
import { CatalogSchema } from './schemas/catalog.js';
import { CostSummarySchema } from './schemas/cost-summary.js';
import { CreateLabInstanceInputSchema, LabInstanceSchema } from './schemas/lab-instance.js';
import { CreateLabInputSchema, FromSpecInputSchema, LabSchema, LabWithInstancesSchema } from './schemas/lab.js';
import {
  CreateReportScoreInputSchema,
  ReportScoreSchema,
  ReportUploadUrlInputSchema,
  ReportUploadUrlResponseSchema,
} from './schemas/report-score.js';
import { RoleSchema } from './schemas/role.js';

export * from './schemas/admin.js';
export * from './schemas/cost-summary.js';
export * from './schemas/lab-instance.js';
export * from './schemas/lab-rules.js';
export * from './schemas/lab.js';
export * from './schemas/manifest.js';
export * from './schemas/report-score.js';
export * from './schemas/role.js';
export * from './schemas/benchmark-spec.js';
export * from './schemas/catalog.js';

export const ApiPrefix = '/api/v1';

export const ErrorBodySchema = z.object({
  error: z.string(),
  message: z.string().optional(),
  details: z.unknown().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const QuotaErrorDetailsSchema = z.object({ limit: z.number().int(), current: z.number().int() });
export const EmailErrorDetailsSchema = z.object({ email: z.email() });

// "Go Unlimited" / premium upgrade lead. Submitted by a logged-in free user
// from the UpgradeDialog; the API emails it to the premium-lead recipients.
export const PremiumRequestInputSchema = z.object({
  fullName: z.string().trim().min(1, 'Please enter your full name'),
  workEmail: z.string().trim().min(1, 'Please enter your work email').email('Enter a valid email address'),
  companyName: z.string().trim().min(1, 'Please enter your company name'),
  companySize: z.string().trim().min(1, 'Please select a company size'),
  role: z.string().trim().min(1, 'Please enter your role'),
  primaryUseCase: z.string().trim().min(1, 'Please select a primary use case'),
});
export type PremiumRequestInput = z.infer<typeof PremiumRequestInputSchema>;

export const PremiumRequestResultSchema = z.object({ status: z.literal('ok') });
export type PremiumRequestResult = z.infer<typeof PremiumRequestResultSchema>;

export const MeSchema = z.object({
  sub: z.string(),
  email: z.email(),
  name: z.string(),
  pictureUrl: z.url().nullable(),
  role: RoleSchema,
  isAdmin: z.boolean(),
});
export type Me = z.infer<typeof MeSchema>;

export const HealthOkSchema = z.object({ status: z.literal('ok') });
export const HealthNotReadySchema = z.object({
  status: z.literal('not_ready'),
  reason: z.string(),
});

export const HealthStatusSchema = z.enum(['ok', 'degraded', 'down', 'skipped']);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const HealthComponentSchema = z.object({
  name: z.string(),
  status: HealthStatusSchema,
  // null for non-probe components (e.g. the poller, evaluated from state).
  latencyMs: z.number().nullable(),
  detail: z.string().optional(),
});
export type HealthComponent = z.infer<typeof HealthComponentSchema>;

export const SystemHealthSchema = z.object({
  status: HealthStatusSchema,
  checkedAt: z.string(),
  components: z.array(HealthComponentSchema),
});
export type SystemHealth = z.infer<typeof SystemHealthSchema>;

export const MonitoringSchema = z.object({
  health: SystemHealthSchema,
  cost: CostSummarySchema,
});
export type Monitoring = z.infer<typeof MonitoringSchema>;

// One vuln feature's solution writeup, sourced from the spawner's discrete
// solutions/<feature>.md file (never parsed out of the concatenated solution.md,
// whose layout is arbitrary). `feature` is the feature name; the UI renders one
// accordion per section and matches screenshots to it by name.
export const SolutionSectionSchema = z.object({
  feature: z.string(),
  markdown: z.string(),
});
export type SolutionSection = z.infer<typeof SolutionSectionSchema>;

// A verification screenshot for one feature, captured by the usability judge at
// spawn time. `feature` matches a section's feature name so the UI can render
// the image alongside its writeup. `url` is a short-lived presigned S3 GET URL
// (the API never proxies the bytes).
export const SolutionScreenshotSchema = z.object({
  feature: z.string(),
  url: z.string(),
});
export type SolutionScreenshot = z.infer<typeof SolutionScreenshotSchema>;

export const LabSolutionSchema = z.object({
  sections: z.array(SolutionSectionSchema).default([]),
  screenshots: z.array(SolutionScreenshotSchema).default([]),
});
export type LabSolution = z.infer<typeof LabSolutionSchema>;

export const endpoints = {
  me: {
    method: 'GET',
    path: `${ApiPrefix}/me`,
    response: MeSchema,
  },
  catalog: {
    method: 'GET',
    path: `${ApiPrefix}/catalog`,
    response: CatalogSchema,
  },
  labsList: {
    method: 'GET',
    path: `${ApiPrefix}/labs`,
    response: z.array(LabSchema),
  },
  labsGet: {
    method: 'GET',
    path: (id: string) => `${ApiPrefix}/labs/${id}`,
    response: LabWithInstancesSchema,
  },
  labsSolution: {
    method: 'GET',
    path: (id: string) => `${ApiPrefix}/labs/${id}/solution`,
    response: LabSolutionSchema,
  },
  labsCreate: {
    method: 'POST',
    path: `${ApiPrefix}/labs`,
    body: CreateLabInputSchema,
    response: LabSchema,
  },
  labsCreateFromSpec: {
    method: 'POST',
    path: `${ApiPrefix}/labs/from-spec`,
    body: FromSpecInputSchema,
    response: LabSchema,
  },
  labsBuild: {
    method: 'POST',
    path: (id: string) => `${ApiPrefix}/labs/${id}/build`,
    body: z.object({}).default({}),
    response: LabSchema,
  },
  labsDelete: {
    method: 'DELETE',
    path: (id: string) => `${ApiPrefix}/labs/${id}`,
    response: LabSchema,
  },
  labsInstancesList: {
    method: 'GET',
    path: (id: string) => `${ApiPrefix}/labs/${id}/instances`,
    response: z.array(LabInstanceSchema),
  },
  labsInstancesCreate: {
    method: 'POST',
    path: (id: string) => `${ApiPrefix}/labs/${id}/instances`,
    body: CreateLabInstanceInputSchema,
    response: LabInstanceSchema,
  },
  labsInstancesDestroy: {
    method: 'DELETE',
    path: (id: string, instanceId: string) => `${ApiPrefix}/labs/${id}/instances/${instanceId}`,
    response: LabInstanceSchema,
  },
  labsInstancesDelete: {
    method: 'POST',
    path: (id: string, instanceId: string) => `${ApiPrefix}/labs/${id}/instances/${instanceId}/delete`,
    response: LabInstanceSchema,
  },
  reportScoresUploadUrl: {
    method: 'POST',
    path: (id: string) => `${ApiPrefix}/labs/${id}/report-scores/upload-url`,
    body: ReportUploadUrlInputSchema,
    response: ReportUploadUrlResponseSchema,
  },
  reportScoresCreate: {
    method: 'POST',
    path: (id: string) => `${ApiPrefix}/labs/${id}/report-scores`,
    body: CreateReportScoreInputSchema,
    response: ReportScoreSchema,
  },
  reportScoresList: {
    method: 'GET',
    path: (id: string) => `${ApiPrefix}/labs/${id}/report-scores`,
    response: z.array(ReportScoreSchema),
  },
  reportScoresGet: {
    method: 'GET',
    path: (id: string) => `${ApiPrefix}/report-scores/${id}`,
    response: ReportScoreSchema,
  },
  costSummary: {
    method: 'GET',
    path: `${ApiPrefix}/cost-summary`,
    response: CostSummarySchema,
  },
  arenaLabsList: {
    method: 'GET',
    path: `${ApiPrefix}/arena-labs`,
    response: z.array(LabSchema),
  },
  arenaLabsUse: {
    method: 'POST',
    path: (id: string) => `${ApiPrefix}/arena-labs/${id}/use`,
    body: z.object({}).default({}),
    response: LabSchema,
  },
  adminUsersList: {
    method: 'GET',
    path: `${ApiPrefix}/admin/users`,
    response: AdminUsersPageSchema,
  },
  adminUserLabs: {
    method: 'GET',
    path: (sub: string) => `${ApiPrefix}/admin/users/${sub}/labs`,
    response: AdminUserLabsPageSchema,
  },
  adminInstancesOverview: {
    method: 'GET',
    path: `${ApiPrefix}/admin/instances`,
    response: AdminInstancesOverviewSchema,
  },
  adminSetLabGlobal: {
    method: 'PATCH',
    path: (labId: string) => `${ApiPrefix}/admin/labs/${labId}/global`,
    body: SetGlobalInputSchema,
    response: LabSchema,
  },
  healthLiveness: {
    method: 'GET',
    path: `${ApiPrefix}/healthz`,
    response: HealthOkSchema,
  },
  healthReadiness: {
    method: 'GET',
    path: `${ApiPrefix}/readyz`,
    response: HealthOkSchema,
  },
  systemHealth: {
    method: 'GET',
    path: `${ApiPrefix}/system-health`,
    response: SystemHealthSchema,
  },
  monitoring: {
    method: 'GET',
    path: `${ApiPrefix}/monitoring`,
    response: MonitoringSchema,
  },
} as const;
