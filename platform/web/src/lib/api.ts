import {
  AdminInstancesOverviewSchema,
  AdminUserLabsPageSchema,
  AdminUsersPageSchema,
  CatalogSchema,
  CreateLabInputSchema,
  CreateReportScoreInputSchema,
  EmailErrorDetailsSchema,
  ErrorBodySchema,
  LabInstanceSchema,
  LabSchema,
  LabSolutionSchema,
  LabWithInstancesSchema,
  MeSchema,
  MonitoringSchema,
  PremiumRequestInputSchema,
  PremiumRequestResultSchema,
  ReportScoreSchema,
  ReportUploadUrlInputSchema,
  ReportUploadUrlResponseSchema,
  type AdminInstancesOverview,
  type AdminUserLabsPage,
  type AdminUserLabsQuery,
  type AdminUsersPage,
  type AdminUsersQuery,
  type Catalog,
  type CreateLabInput,
  type CreateReportScoreInput,
  type Lab,
  type LabInstance,
  type LabSolution,
  type LabWithInstances,
  type Me,
  type Monitoring,
  type PremiumRequestInput,
  type PremiumRequestResult,
  type ReportScore,
  type ReportUploadUrlInput,
  type ReportUploadUrlResponse,
} from '@arena/api/contract';
import { z } from 'zod';
import { apiBaseUrl, demoMode } from './env.js';
import { getOidc } from './oidc.js';

class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = 'ApiError';
  }
}

const fetchWithAuth = async (path: string, init: RequestInit): Promise<Response> => {
  const oidc = await getOidc();
  const headers = new Headers(init.headers);
  if (oidc.isUserLoggedIn) {
    const accessToken = await oidc.getAccessToken();
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  return fetch(`${apiBaseUrl}${path}`, { ...init, headers });
};

const callApi = async <T>(method: string, path: string, body: unknown, responseSchema: z.ZodType<T>): Promise<T> => {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, headers };
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetchWithAuth(path, init);
  if (res.status === 204) {
    return responseSchema.parse(null);
  }
  const json: unknown = await res.json();
  if (!res.ok) {
    const parsed = ErrorBodySchema.safeParse(json);
    const message = parsed.success ? (parsed.data.message ?? parsed.data.error) : `HTTP ${String(res.status)}`;
    throw new ApiError(res.status, json, message);
  }
  return responseSchema.parse(json);
};

// Upload straight to S3 via a presigned PUT. This URL is pre-authenticated, so
// it must NOT carry our bearer token (that would break the signature) — hence a
// raw fetch rather than callApi/fetchWithAuth.
const putToSignedUrl = async (uploadUrl: string, file: File, contentType: string): Promise<void> => {
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': contentType },
  });
  if (!res.ok) {
    throw new Error(`Upload failed (HTTP ${String(res.status)})`);
  }
};

const realApi = {
  me: (): Promise<Me> => callApi('GET', '/api/v1/me', null, MeSchema),
  catalog: (): Promise<Catalog> => callApi('GET', '/api/v1/catalog', null, CatalogSchema),
  monitoring: (): Promise<Monitoring> => callApi('GET', '/api/v1/monitoring', null, MonitoringSchema),
  labsList: (): Promise<Lab[]> => callApi('GET', '/api/v1/labs', null, z.array(LabSchema)),
  labsGet: (id: string): Promise<LabWithInstances> =>
    callApi('GET', `/api/v1/labs/${id}`, null, LabWithInstancesSchema),
  labsSolution: (id: string): Promise<LabSolution> =>
    callApi('GET', `/api/v1/labs/${id}/solution`, null, LabSolutionSchema),
  labsCreate: (input: CreateLabInput): Promise<Lab> =>
    callApi('POST', '/api/v1/labs', CreateLabInputSchema.parse(input), LabSchema),
  labsBuild: (id: string): Promise<Lab> => callApi('POST', `/api/v1/labs/${id}/build`, {}, LabSchema),
  labsDelete: (id: string): Promise<Lab> => callApi('DELETE', `/api/v1/labs/${id}`, null, LabSchema),
  labsInstancesList: (id: string): Promise<LabInstance[]> =>
    callApi('GET', `/api/v1/labs/${id}/instances`, null, z.array(LabInstanceSchema)),
  labsInstancesCreate: (id: string): Promise<LabInstance> =>
    callApi('POST', `/api/v1/labs/${id}/instances`, {}, LabInstanceSchema),
  labsInstancesDestroy: (id: string, instanceId: string): Promise<LabInstance> =>
    callApi('DELETE', `/api/v1/labs/${id}/instances/${instanceId}`, null, LabInstanceSchema),
  labsInstancesDelete: (id: string, instanceId: string): Promise<LabInstance> =>
    callApi('POST', `/api/v1/labs/${id}/instances/${instanceId}/delete`, null, LabInstanceSchema),
  reportScoreUploadUrl: (labId: string, input: ReportUploadUrlInput): Promise<ReportUploadUrlResponse> =>
    callApi(
      'POST',
      `/api/v1/labs/${labId}/report-scores/upload-url`,
      ReportUploadUrlInputSchema.parse(input),
      ReportUploadUrlResponseSchema,
    ),
  reportScorePut: (uploadUrl: string, file: File, contentType: string): Promise<void> =>
    putToSignedUrl(uploadUrl, file, contentType),
  reportScoresCreate: (labId: string, input: CreateReportScoreInput): Promise<ReportScore> =>
    callApi(
      'POST',
      `/api/v1/labs/${labId}/report-scores`,
      CreateReportScoreInputSchema.parse(input),
      ReportScoreSchema,
    ),
  reportScoresList: (labId: string): Promise<ReportScore[]> =>
    callApi('GET', `/api/v1/labs/${labId}/report-scores`, null, z.array(ReportScoreSchema)),
  reportScoresGet: (id: string): Promise<ReportScore> =>
    callApi('GET', `/api/v1/report-scores/${id}`, null, ReportScoreSchema),
  arenaLabsList: (): Promise<Lab[]> => callApi('GET', '/api/v1/arena-labs', null, z.array(LabSchema)),
  arenaLabsUse: (id: string): Promise<Lab> => callApi('POST', `/api/v1/arena-labs/${id}/use`, {}, LabSchema),
  adminUsersList: (query: AdminUsersQuery): Promise<AdminUsersPage> => {
    const params = new URLSearchParams({ page: String(query.page), search: query.search });
    if (query.plan) params.set('plan', query.plan);
    if (query.hasRunning) params.set('hasRunning', 'true');
    if (query.hasLabs) params.set('hasLabs', 'true');
    return callApi('GET', `/api/v1/admin/users?${params.toString()}`, null, AdminUsersPageSchema);
  },
  adminUserLabs: (sub: string, query: AdminUserLabsQuery): Promise<AdminUserLabsPage> => {
    const params = new URLSearchParams({ page: String(query.page) });
    if (query.search) params.set('search', query.search);
    if (query.sort) params.set('sort', query.sort);
    if (query.order) params.set('order', query.order);
    return callApi('GET', `/api/v1/admin/users/${sub}/labs?${params.toString()}`, null, AdminUserLabsPageSchema);
  },
  adminInstancesOverview: (): Promise<AdminInstancesOverview> =>
    callApi('GET', '/api/v1/admin/instances', null, AdminInstancesOverviewSchema),
  adminSetLabGlobal: (labId: string, isGlobal: boolean): Promise<Lab> =>
    callApi('PATCH', `/api/v1/admin/labs/${labId}/global`, { isGlobal }, LabSchema),
  premiumRequest: (input: PremiumRequestInput): Promise<PremiumRequestResult> =>
    callApi('POST', '/api/v1/premium-request', PremiumRequestInputSchema.parse(input), PremiumRequestResultSchema),
};

type PlatformApi = typeof realApi;

let api: PlatformApi;

if (demoMode) {
  const loadDemoApi = async (): Promise<PlatformApi> => {
    const demoLabsModule = await import('./demo-labs.js');
    return demoLabsModule.demoApi;
  };

  api = {
    me: async (): Promise<Me> => (await loadDemoApi()).me(),
    catalog: async (): Promise<Catalog> => (await loadDemoApi()).catalog(),
    monitoring: async (): Promise<Monitoring> => (await loadDemoApi()).monitoring(),
    labsList: async (): Promise<Lab[]> => (await loadDemoApi()).labsList(),
    labsGet: async (id: string): Promise<LabWithInstances> => (await loadDemoApi()).labsGet(id),
    labsSolution: async (id: string): Promise<LabSolution> => (await loadDemoApi()).labsSolution(id),
    labsCreate: async (input: CreateLabInput): Promise<Lab> => (await loadDemoApi()).labsCreate(input),
    labsBuild: async (id: string) => (await loadDemoApi()).labsBuild(id),
    labsDelete: async (id: string) => (await loadDemoApi()).labsDelete(id),
    labsInstancesList: async (id: string) => (await loadDemoApi()).labsInstancesList(id),
    labsInstancesCreate: async (id: string) => (await loadDemoApi()).labsInstancesCreate(id),
    labsInstancesDestroy: async (id: string, instanceId: string) =>
      (await loadDemoApi()).labsInstancesDestroy(id, instanceId),
    labsInstancesDelete: async (id: string, instanceId: string) =>
      (await loadDemoApi()).labsInstancesDelete(id, instanceId),
    reportScoreUploadUrl: async (labId: string, input: ReportUploadUrlInput) =>
      (await loadDemoApi()).reportScoreUploadUrl(labId, input),
    reportScorePut: async (uploadUrl: string, file: File, contentType: string) =>
      (await loadDemoApi()).reportScorePut(uploadUrl, file, contentType),
    reportScoresCreate: async (labId: string, input: CreateReportScoreInput) =>
      (await loadDemoApi()).reportScoresCreate(labId, input),
    reportScoresList: async (labId: string) => (await loadDemoApi()).reportScoresList(labId),
    reportScoresGet: async (id: string) => (await loadDemoApi()).reportScoresGet(id),
    arenaLabsList: async () => (await loadDemoApi()).arenaLabsList(),
    arenaLabsUse: async (id: string) => (await loadDemoApi()).arenaLabsUse(id),
    adminUsersList: async (query: AdminUsersQuery) => (await loadDemoApi()).adminUsersList(query),
    adminUserLabs: async (sub: string, query: AdminUserLabsQuery) => (await loadDemoApi()).adminUserLabs(sub, query),
    adminInstancesOverview: async () => (await loadDemoApi()).adminInstancesOverview(),
    adminSetLabGlobal: async (labId: string, isGlobal: boolean) =>
      (await loadDemoApi()).adminSetLabGlobal(labId, isGlobal),
    // Demo mode has no backend; pretend the lead was accepted.
    premiumRequest: (_input: PremiumRequestInput): Promise<PremiumRequestResult> => Promise.resolve({ status: 'ok' }),
  };
} else {
  api = realApi;
}

export const isEmailNotAllowedError = (err: unknown): err is ApiError =>
  err instanceof ApiError &&
  err.status === 403 &&
  ErrorBodySchema.safeParse(err.body).data?.error === 'email_not_allowed';

export const emailFromDeniedError = (err: unknown): string | null => {
  if (!isEmailNotAllowedError(err)) return null;
  return EmailErrorDetailsSchema.safeParse(errorDetails(err)).data?.email ?? null;
};

export const errorCode = (err: unknown): string | null =>
  err instanceof ApiError ? (ErrorBodySchema.safeParse(err.body).data?.error ?? null) : null;

export const errorDetails = (err: unknown): unknown =>
  err instanceof ApiError ? ErrorBodySchema.safeParse(err.body).data?.details : undefined;

export { ApiError, api };
