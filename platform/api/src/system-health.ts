import { sql } from 'drizzle-orm';
import { resolveJwksUrl } from './auth.js';
import { type AwsClients, getTextFromS3IfExists } from './aws.js';
import type { Config } from './config.js';
import type { HealthComponent, HealthStatus, SystemHealth } from './contract.js';
import type { Db } from './db.js';
import type { PollerHealth } from './poller.js';

// Deep, per-dependency view of the platform API's health. Kept deliberately
// separate from the /healthz (liveness) and /readyz (readiness) orchestration
// probes: a degraded non-critical dependency here must never affect ALB
// routing. This is the reusable unit — the HTTP route is one caller; a future
// scheduled Slack alerter imports `runHealthChecks` directly (no HTTP/auth).

export type HealthCheckDeps = {
  db: Db;
  aws: AwsClients;
  config: Config;
  pollerHealth: PollerHealth;
};

const CHECK_TIMEOUT_MS = 2000;
// A tick is considered stale once it's older than this many poll intervals.
const STALE_TICK_MULTIPLIER = 4;

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Worst non-`skipped` status wins. `skipped` ranks below `ok`, so a report of
// all-skipped (e.g. control plane disabled in dev) surfaces as overall `ok`.
const RANK: Record<HealthStatus, number> = { skipped: 0, ok: 1, degraded: 2, down: 3 };

export const overallStatus = (components: HealthComponent[]): HealthStatus =>
  components.reduce<HealthStatus>((worst, c) => (RANK[c.status] > RANK[worst] ? c.status : worst), 'ok');

const withTimeout = async <T>(label: string, fn: () => Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([fn(), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

// Runs one probe, timing it and mapping any throw/timeout to a `down` component.
const probe = async (
  name: string,
  fn: () => Promise<{ status: HealthStatus; detail?: string }>,
): Promise<HealthComponent> => {
  const start = Date.now();
  try {
    const { status, detail } = await withTimeout(name, fn, CHECK_TIMEOUT_MS);
    return { name, status, latencyMs: Date.now() - start, detail };
  } catch (err) {
    return { name, status: 'down', latencyMs: Date.now() - start, detail: errMessage(err) };
  }
};

const checkPostgres = (db: Db) => async (): Promise<{ status: HealthStatus }> => {
  await db.execute(sql`select 1`);
  return { status: 'ok' };
};

const checkOidc = (config: Config) => async (): Promise<{ status: HealthStatus; detail?: string }> => {
  const url = resolveJwksUrl(config);
  const res = await fetch(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  if (!res.ok) return { status: 'down', detail: `jwks fetch returned ${res.status}` };
  return { status: 'ok' };
};

// Object-level reachability probe. The api task role holds s3:GetObject on the
// bucket but not s3:ListBucket, so HeadBucket would 403; a GetObject on a
// sentinel key returns 404 (mapped to null by the helper) when the bucket is
// reachable and creds are valid, and throws on AccessDenied / NoSuchBucket /
// network errors — which the caller maps to `down`.
const checkControlPlaneS3 =
  (aws: AwsClients, config: Config) => async (): Promise<{ status: HealthStatus; detail?: string }> => {
    if (!config.arenaControlS3Bucket) return { status: 'skipped', detail: 'control plane disabled' };
    await getTextFromS3IfExists(aws, config.arenaControlS3Bucket, '.system-health-probe');
    return { status: 'ok' };
  };

// Pure evaluation of the background poller's liveness from its shared state.
// Lambda/SFN aren't probed directly (no safe read-only ping); the poller
// exercises them every tick, so a healthy poller is the control-plane signal.
export const evaluatePoller = (health: PollerHealth, pollIntervalMs: number, now: Date): HealthComponent => {
  if (!health.enabled) {
    return { name: 'poller', status: 'skipped', latencyMs: null, detail: 'poller disabled' };
  }
  if (!health.lastTickCompletedAt) {
    return health.lastError
      ? { name: 'poller', status: 'down', latencyMs: null, detail: `first tick failed: ${health.lastError}` }
      : { name: 'poller', status: 'degraded', latencyMs: null, detail: 'no tick completed yet' };
  }
  const ageMs = now.getTime() - health.lastTickCompletedAt.getTime();
  const staleAfterMs = STALE_TICK_MULTIPLIER * pollIntervalMs;
  if (ageMs > staleAfterMs) {
    return {
      name: 'poller',
      status: 'down',
      latencyMs: null,
      detail: `last successful tick ${Math.round(ageMs / 1000)}s ago (stale)`,
    };
  }
  if (health.lastError) {
    return { name: 'poller', status: 'degraded', latencyMs: null, detail: `recent tick errored: ${health.lastError}` };
  }
  return { name: 'poller', status: 'ok', latencyMs: null };
};

export const runHealthChecks = async (deps: HealthCheckDeps, now: Date = new Date()): Promise<SystemHealth> => {
  const [postgres, oidc, controlPlaneS3] = await Promise.all([
    probe('postgres', checkPostgres(deps.db)),
    probe('oidc', checkOidc(deps.config)),
    probe('controlPlaneS3', checkControlPlaneS3(deps.aws, deps.config)),
  ]);
  const poller = evaluatePoller(deps.pollerHealth, deps.config.controlPlanePollIntervalMs, now);
  const components = [postgres, oidc, controlPlaneS3, poller];
  return { status: overallStatus(components), checkedAt: now.toISOString(), components };
};
