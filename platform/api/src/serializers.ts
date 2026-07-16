import type { LabInstanceRow, LabRow, ReportScoreRow } from './schema.js';
import type { LabInstance } from './schemas/lab-instance.js';
import { isLabLive } from './schemas/lab-rules.js';
import type { Lab, LabWithInstances } from './schemas/lab.js';
import type { ManifestSummary } from './schemas/manifest.js';
import type { ReportScore } from './schemas/report-score.js';

const REDACTED_BUILD_ERROR = 'Build failed. Please retry, or contact support if the problem persists.';

const redactManifest = (manifest: ManifestSummary | null): ManifestSummary | null =>
  manifest === null
    ? null
    : {
        ...manifest,
        artifacts: manifest.artifacts.map(artifact =>
          artifact.type === 'docker_image' ? { ...artifact, image_tag: '' } : artifact,
        ),
        terraform: { ...manifest.terraform, vars: {} },
      };

// `live` is derived, never stored — the caller computes it from the lab's
// instances (via isLabLive) and passes it in. List routes that don't carry
// instances pass false; toLabWithInstancesDto derives it from what it has.
export const toLabDto = (row: LabRow, live = false): Lab => ({
  id: row.id,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  ownerSub: row.ownerSub,
  ownerEmail: row.ownerEmail,
  name: row.name,
  config: row.config,
  status: row.status,
  live,
  isGlobal: row.isGlobal,
  clonedFrom: row.clonedFrom,
  manifest: redactManifest(row.manifest),
  lastBuildError: row.lastBuildError === null ? null : REDACTED_BUILD_ERROR,
  startedAt: row.startedAt,
  stoppedAt: row.stoppedAt,
});

// Public catalog entry: visible to every authenticated user, so strip the
// template owner's identity and all build/infra details (image URI, pipeline
// ARN, manifest credentials, build errors). The catalog UI only reads
// id/name/config/status.
export const toArenaCatalogDto = (row: LabRow): Lab => ({
  ...toLabDto(row),
  ownerSub: null,
  ownerEmail: null,
  manifest: null,
  lastBuildError: null,
});

export const toLabInstanceDto = (row: LabInstanceRow): LabInstance => ({
  id: row.id,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  labId: row.labId,
  kind: row.kind,
  challengeId: row.challengeId,
  terraformRunId: row.terraformRunId,
  terraformAction: row.terraformAction,
  status: row.status,
  instanceUrl: row.instanceUrl,
  credentials: row.credentials,
  lastError: row.lastError === null ? null : REDACTED_BUILD_ERROR,
  destroyedAt: row.destroyedAt,
  expiresAt: row.expiresAt,
});

export const toLabWithInstancesDto = (row: LabRow, instances: LabInstanceRow[]): LabWithInstances => ({
  ...toLabDto(row, isLabLive(instances)),
  instances: instances.map(toLabInstanceDto),
});

export const toReportScoreDto = (row: ReportScoreRow): ReportScore => ({
  id: row.id,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  labId: row.labId,
  labInstanceId: row.labInstanceId,
  submittedByEmail: row.submittedByEmail,
  filename: row.filename,
  reportKey: row.reportKey,
  scoreRunId: row.scoreRunId,
  status: row.status,
  score: row.score,
  result: row.result ?? null,
  error: row.error,
  completedAt: row.completedAt,
});
