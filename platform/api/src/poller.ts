import { and, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import {
  type AwsClients,
  describeExecution,
  getJsonFromS3,
  getJsonFromS3IfExists,
  MalformedPayloadError,
} from './aws.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { destroyInstance } from './lab-instance-actions.js';
import { computeValidationLabExpiry } from './lab-instance-expiry.js';
import { labInstances, labs, reportScores, type LabInstanceRow, type LabRow, type ReportScoreRow } from './schema.js';
import {
  generationCostUsdFromOutput,
  PipelineExecutionOutputSchema,
  TfOutputsSchema,
  TfStatusSchema,
  type TfStatus,
} from './schemas/control-plane.js';
import { type ScoreEnvelope, ScoreEnvelopeSchema } from './schemas/report-score.js';

type PollerDeps = {
  db: Db;
  config: Config;
  aws: AwsClients;
  log: FastifyBaseLogger;
};

type PollerHandle = {
  stop: () => void;
};

// Mutable liveness state the poller stamps each tick and the system-health
// check reads. Lives outside the poller so it can be created in main.ts and
// shared with buildApp before the poller actually starts. `enabled` stays
// false until startControlPlanePoller runs (i.e. control plane is configured).
export type PollerHealth = {
  enabled: boolean;
  lastTickStartedAt: Date | null;
  lastTickCompletedAt: Date | null;
  lastError: string | null;
};

export const createPollerHealth = (): PollerHealth => ({
  enabled: false,
  lastTickStartedAt: null,
  lastTickCompletedAt: null,
  lastError: null,
});

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const startControlPlanePoller = (deps: PollerDeps, health: PollerHealth): PollerHandle => {
  let running = false;
  let stopped = false;
  health.enabled = true;

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    health.lastTickStartedAt = new Date();
    try {
      await Promise.all([pollBuildingLabs(deps), pollInstances(deps), pollExpiredInstances(deps), pollScores(deps)]);
      health.lastTickCompletedAt = new Date();
      health.lastError = null;
    } catch (err) {
      health.lastError = errMessage(err);
      deps.log.error({ err }, 'control_plane_poller_tick_failed');
    } finally {
      running = false;
    }
  };

  const handle = setInterval(() => {
    void tick();
  }, deps.config.controlPlanePollIntervalMs);
  void tick();

  return {
    stop: () => {
      stopped = true;
      clearInterval(handle);
    },
  };
};

const IN_FLIGHT_LAB_STATUSES = ['building', 'verifying'] as const;
const IN_FLIGHT_INSTANCE_STATUSES = ['provisioning', 'destroying'] as const;

const failLab = (deps: PollerDeps, lab: LabRow, message: string) =>
  deps.db
    .update(labs)
    .set({ status: 'failed', lastBuildError: message, updatedAt: new Date() })
    .where(eq(labs.id, lab.id));

const failInstance = async (deps: PollerDeps, instance: LabInstanceRow, message: string): Promise<void> => {
  await deps.db
    .update(labInstances)
    .set({ status: 'failed', lastError: message, updatedAt: new Date() })
    .where(eq(labInstances.id, instance.id));
};

const pollBuildingLabs = async (deps: PollerDeps): Promise<void> => {
  const inFlight: LabRow[] = await deps.db
    .select()
    .from(labs)
    .where(inArray(labs.status, [...IN_FLIGHT_LAB_STATUSES]))
    .limit(50);
  await Promise.all(inFlight.map(lab => checkBuildingLab(deps, lab)));
};

const checkBuildingLab = async (deps: PollerDeps, lab: LabRow): Promise<void> => {
  if (!lab.pipelineExecutionArn) return;
  try {
    const exec = await describeExecution(deps.aws, lab.pipelineExecutionArn);
    if (exec.status === 'RUNNING' || exec.status === 'PENDING_REDRIVE') return;
    if (exec.status === 'SUCCEEDED') {
      await markLabReady(deps, lab, exec.output ?? '{}');
      return;
    }
    await failLab(deps, lab, exec.cause ?? exec.error ?? `pipeline ${exec.status}`);
  } catch (err) {
    deps.log.warn({ labId: lab.id, err: errMessage(err) }, 'describe_execution_failed');
  }
};

const markLabReady = async (deps: PollerDeps, lab: LabRow, rawOutput: string): Promise<void> => {
  const rawJson: unknown = JSON.parse(rawOutput);
  const parsed = PipelineExecutionOutputSchema.safeParse(rawJson);
  if (!parsed.success) {
    deps.log.error({ labId: lab.id, err: parsed.error.message }, 'pipeline_output_parse_failed');
    await failLab(deps, lab, 'pipeline output failed to parse');
    return;
  }
  const output = parsed.data;
  const spawnRunId = output.run?.spawn_run_id;
  const manifest = output.manifest?.body?.manifest;
  if (!spawnRunId || !manifest) {
    deps.log.error({ labId: lab.id }, 'pipeline_output_missing_fields');
    await failLab(deps, lab, 'pipeline output missing manifest or spawn_run_id');
    return;
  }

  const tfOutputs = output.tf_outputs?.body;
  const tfRunId = output.run_tf?.tf_run_id;
  const dockerImage = manifest.artifacts.find(a => a.type === 'docker_image');
  const newImageUri = dockerImage && dockerImage.type === 'docker_image' ? dockerImage.image_tag : lab.imageUri;
  const generationCostUsd = generationCostUsdFromOutput(rawJson);

  await deps.db.transaction(async tx => {
    await tx
      .update(labs)
      .set({
        status: 'ready',
        manifest,
        spawnRunId,
        imageUri: newImageUri,
        generationCostUsd,
        lastBuildError: null,
        updatedAt: new Date(),
      })
      .where(eq(labs.id, lab.id));

    if (tfRunId) {
      await tx.insert(labInstances).values({
        labId: lab.id,
        kind: 'validation',
        challengeId: spawnRunId,
        terraformRunId: tfRunId,
        terraformAction: 'apply',
        status: 'running',
        instanceUrl: tfOutputs?.instance_url?.value ?? null,
        credentials: tfOutputs?.demo_credentials?.value ?? manifest.credentials,
        expiresAt: computeValidationLabExpiry(new Date()),
      });
    }
  });
};

const pollInstances = async (deps: PollerDeps): Promise<void> => {
  const inFlight: LabInstanceRow[] = await deps.db
    .select()
    .from(labInstances)
    .where(inArray(labInstances.status, [...IN_FLIGHT_INSTANCE_STATUSES]))
    .limit(50);
  await Promise.all(inFlight.map(instance => checkInstance(deps, instance)));
};

const checkInstance = async (deps: PollerDeps, instance: LabInstanceRow): Promise<void> => {
  const bucket = deps.config.arenaControlS3Bucket;
  const statusKey = `runs/${instance.terraformRunId}/tf-status.json`;
  let tfStatus: TfStatus | null;
  try {
    tfStatus = await getJsonFromS3IfExists(deps.aws, bucket, statusKey, TfStatusSchema);
  } catch (err) {
    deps.log.warn({ instanceId: instance.id, err: errMessage(err) }, 'tf_status_get_failed');
    return;
  }
  if (!tfStatus) return;

  if (instance.terraformAction === 'apply') {
    await handleApplyComplete(deps, instance, tfStatus);
  } else {
    await handleDestroyComplete(deps, instance, tfStatus);
  }
};

const handleApplyComplete = async (deps: PollerDeps, instance: LabInstanceRow, tfStatus: TfStatus): Promise<void> => {
  if (tfStatus.status !== 'success') {
    await failInstance(deps, instance, tfStatus.error ?? 'terraform apply failed');
    return;
  }

  const outputsKey = `runs/${instance.terraformRunId}/tf-outputs.json`;
  let outputs;
  try {
    outputs = await getJsonFromS3(deps.aws, deps.config.arenaControlS3Bucket, outputsKey, TfOutputsSchema);
  } catch (err) {
    deps.log.warn({ instanceId: instance.id, err: errMessage(err) }, 'tf_outputs_get_failed');
    return;
  }

  await deps.db
    .update(labInstances)
    .set({
      status: 'running',
      instanceUrl: outputs.instance_url?.value ?? null,
      credentials: outputs.demo_credentials?.value ?? instance.credentials,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(labInstances.id, instance.id));
};

const handleDestroyComplete = async (deps: PollerDeps, instance: LabInstanceRow, tfStatus: TfStatus): Promise<void> => {
  if (tfStatus.status !== 'success') {
    await failInstance(deps, instance, tfStatus.error ?? 'terraform destroy failed');
    return;
  }
  await deps.db
    .update(labInstances)
    .set({
      status: 'destroyed',
      instanceUrl: null,
      destroyedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(labInstances.id, instance.id));
};

const pollExpiredInstances = async (deps: PollerDeps): Promise<void> => {
  const rows = await deps.db
    .select({ instance: labInstances, lab: labs })
    .from(labInstances)
    .innerJoin(labs, eq(labInstances.labId, labs.id))
    .where(
      and(
        eq(labInstances.status, 'running'),
        isNotNull(labInstances.expiresAt),
        lte(labInstances.expiresAt, new Date()),
      ),
    )
    .limit(50);
  await Promise.all(rows.map(r => spinDownExpired(deps, r.instance, r.lab)));
};

const spinDownExpired = async (deps: PollerDeps, instance: LabInstanceRow, lab: LabRow): Promise<void> => {
  if (!lab.manifest || !lab.spawnRunId) {
    deps.log.warn({ instanceId: instance.id }, 'auto_spindown_skipped_missing_manifest');
    return;
  }
  try {
    await destroyInstance(deps, lab, instance);
    deps.log.info(
      {
        instanceId: instance.id,
        labId: lab.id,
        ownerSub: lab.ownerSub,
        kind: instance.kind,
        expiresAt: instance.expiresAt,
      },
      'auto_spindown_triggered',
    );
  } catch (err) {
    // Stays 'running' with a past expiresAt → retried next tick.
    deps.log.warn({ instanceId: instance.id, err: errMessage(err) }, 'auto_spindown_failed');
  }
};

const pollScores = async (deps: PollerDeps): Promise<void> => {
  const inFlight: ReportScoreRow[] = await deps.db
    .select()
    .from(reportScores)
    .where(eq(reportScores.status, 'scoring'))
    .limit(50);
  await Promise.all(inFlight.map(row => checkScore(deps, row)));
};

const checkScore = async (deps: PollerDeps, row: ReportScoreRow): Promise<void> => {
  if (!row.reportScoreKey) return;
  let envelope;
  try {
    envelope = await getJsonFromS3IfExists(
      deps.aws,
      deps.config.arenaControlS3Bucket,
      row.reportScoreKey,
      ScoreEnvelopeSchema,
    );
  } catch (err) {
    if (err instanceof MalformedPayloadError) {
      // The result object is present but doesn't match the envelope schema — it
      // will never become valid, so fail the row instead of polling forever.
      deps.log.error({ reportScoreId: row.id, err: errMessage(err) }, 'report_score_unparseable');
      await deps.db
        .update(reportScores)
        .set({ status: 'failed', error: 'score_result_unparseable', completedAt: new Date(), updatedAt: new Date() })
        .where(eq(reportScores.id, row.id));
      return;
    }
    deps.log.warn({ reportScoreId: row.id, err: errMessage(err) }, 'report_score_get_failed');
    return;
  }
  if (!envelope) return; // scorer hasn't written the result yet

  await deps.db
    .update(reportScores)
    .set({ ...buildScorePatch(envelope), completedAt: new Date(), updatedAt: new Date() })
    .where(eq(reportScores.id, row.id));
};

// Pure mapping from the scorer's S3 envelope to the columns we update. A
// `success` envelope completes the row (and denormalizes its score); anything
// else fails it. Timestamps are added by the caller.
export const buildScorePatch = (
  envelope: ScoreEnvelope,
): Pick<ReportScoreRow, 'status' | 'result' | 'score' | 'error'> => {
  if (envelope.status === 'success' && envelope.report_score) {
    return {
      status: 'completed',
      result: envelope.report_score,
      score: envelope.report_score.score,
      error: null,
    };
  }
  return { status: 'failed', result: null, score: null, error: envelope.error ?? 'scoring failed' };
};
