import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { labs, type LabRow } from './schema.js';
import { ManifestSummarySchema, type ManifestSummary } from './schemas/manifest.js';

// The spawner CLI prints exactly one `[arena] BUILD_FAILED {json}` line on
// failure (arena/cli.py). Parsing that single structured marker — rather than
// scraping free-text log lines — is the robust mirror of how the production
// pipeline reads the spawner's S3 error envelope.
const BUILD_FAILED_MARKER = 'BUILD_FAILED ';
const BuildFailedSchema = z.object({ reason: z.string(), message: z.string() });

const parseBuildFailure = (output: string): { reason: string; message: string } | null => {
  const at = output.lastIndexOf(BUILD_FAILED_MARKER);
  if (at === -1) return null;
  const jsonStart = at + BUILD_FAILED_MARKER.length;
  const newline = output.indexOf('\n', jsonStart);
  const raw = output.slice(jsonStart, newline === -1 ? undefined : newline);
  try {
    return BuildFailedSchema.parse(JSON.parse(raw));
  } catch (err) {
    // A malformed marker is the only expected failure — bad JSON (SyntaxError)
    // or a payload that doesn't match the schema (ZodError). Treat those as "no
    // usable failure message" and fall back; let anything else surface.
    if (err instanceof SyntaxError || err instanceof z.ZodError) return null;
    throw err;
  }
};

// Local-dev bridge: run the spawner CLI (`arena spawn --local`) on the host so a lab
// build from any UI (home generator or advanced page) produces a real lab +
// Docker image with real `[arena]` logs, instead of the synthetic simulation.
// Enabled by ARENA_LOCAL_SPAWN when no AWS control plane is configured; both run
// in the no-control-plane branch of the build route, so the request returns
// immediately and this finishes the build in the background like the poller.

// The spawner derives its image tag / run dir from the spec id; mirror the
// 8-hex id the build route already assigns so artifacts line up.
const specIdForLab = (labId: string): string => labId.replace(/-/g, '').slice(0, 8);

// Watchdog: a local spawn shouldn't outlast a real build by much (the UI quotes
// ~35m). Past this, kill the child and fail the lab so a hung spawner that never
// exits can't strand it in `building` — mirroring the time-bounded build paths.
const SPAWN_WATCHDOG_MS = 60 * 60_000;

const markFailed = (
  db: Db,
  log: FastifyBaseLogger,
  labId: string,
  reason: string,
  logPath?: string,
): Promise<unknown> => {
  log.error({ labId, reason, logPath }, 'local spawn failed');
  return db
    .update(labs)
    .set({ status: 'failed', lastBuildError: reason, updatedAt: new Date() })
    .where(eq(labs.id, labId));
};

export const scheduleLocalSpawn = (db: Db, log: FastifyBaseLogger, config: Config, lab: LabRow): void => {
  // Any escape (e.g. the temp dir / spec write fails before the child starts)
  // must still fail the lab — never leave it stuck in `building`.
  void runLocalSpawn(db, log, config, lab).catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    return markFailed(db, log, lab.id, `local_spawn_unhandled: ${detail}`).catch((dbErr: unknown) =>
      log.error({ dbErr, labId: lab.id }, 'local_spawn_mark_failed_failed'),
    );
  });
};

const runLocalSpawn = async (db: Db, log: FastifyBaseLogger, config: Config, lab: LabRow): Promise<void> => {
  const specId = specIdForLab(lab.id);
  // Default assumes the API runs from platform/api (so ../../spawner is the
  // repo-root spawner); set ARENA_SPAWNER_DIR when running from anywhere else.
  const spawnerDir = config.arenaSpawnerDir || path.resolve(process.cwd(), '../../spawner');
  // Not cleaned up on purpose: the workdir (spec + spawn.log + run output) is
  // kept for post-build inspection, mirroring the spawner's own run-dir habit.
  const workRoot = await mkdtemp(path.join(tmpdir(), `arena-lab-${specId}-`));
  const runsDir = path.join(workRoot, 'runs');
  const specPath = path.join(workRoot, 'spec.yaml');
  const logPath = path.join(workRoot, 'spawn.log');

  // JSON is valid YAML, so the spawner's `Spec.from_yaml` parses this directly —
  // no yaml dependency needed on the API side.
  await writeFile(specPath, JSON.stringify({ id: specId, name: lab.name, ...lab.config }, null, 2));
  log.info({ labId: lab.id, specPath, spawnerDir, logPath }, 'local spawn starting');

  const child = spawn('uv', ['run', '--extra', 'local', 'arena', 'spawn', '--local', specPath], {
    cwd: spawnerDir,
    env: { ...process.env, ARENA_RUNS_DIR: runsDir },
  });
  const logFile = createWriteStream(logPath);
  let output = '';
  const onChunk = (buf: Buffer): void => {
    const text = buf.toString();
    logFile.write(text);
    output += text;
    for (const line of text.split('\n')) {
      if (line.includes('[arena]')) log.info({ labId: lab.id }, line.trimEnd());
    }
  };
  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  // When the process can't start (e.g. `uv` not on PATH) it never prints a
  // BUILD_FAILED marker, so carry the spawn error itself as the fallback reason.
  let startError = '';
  const exitCode = await new Promise<number>((resolve, reject) => {
    // Watchdog: if the spawner hangs and never closes, kill it and fail so the
    // lab doesn't sit in `building` forever.
    const watchdog = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`local spawn exceeded ${SPAWN_WATCHDOG_MS / 60_000}m watchdog`));
    }, SPAWN_WATCHDOG_MS);
    // `error` fires (and `close` may not) when the process can't start — e.g.
    // `uv` is not on PATH. Reject so the failure path runs instead of hanging.
    child.on('error', err => {
      clearTimeout(watchdog);
      reject(err);
    });
    child.on('close', code => {
      clearTimeout(watchdog);
      resolve(code ?? 1);
    });
  }).catch((err: unknown): number => {
    startError = err instanceof Error ? err.message : String(err);
    return 1;
  });
  logFile.end();

  if (exitCode !== 0) {
    const failure = parseBuildFailure(output);
    await markFailed(db, log, lab.id, failure?.message || startError || `spawner exited ${exitCode}`, logPath);
    return;
  }

  // Success: the CLI prints the final manifest right after the `SUCCESS` marker.
  // Parse that, not `work/manifest.json` — the agent's file predates the image
  // build, so it lacks the built image_tag and public_endpoints.
  let manifest: ManifestSummary;
  try {
    const jsonStart = output.indexOf('{', output.lastIndexOf('[arena] SUCCESS'));
    manifest = ManifestSummarySchema.parse(JSON.parse(output.slice(jsonStart)));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    await markFailed(db, log, lab.id, `manifest_unreadable: ${detail}`, logPath);
    return;
  }
  const imageTag = manifest.artifacts.find(a => a.type === 'docker_image')?.image_tag ?? null;
  // The run id is the image tag's suffix (`arena-local:<specId>-<hex>`).
  const runId = imageTag?.split(':')[1] ?? specId;

  await db
    .update(labs)
    .set({
      status: 'ready',
      manifest,
      spawnRunId: runId,
      imageUri: imageTag,
      lastBuildError: null,
      updatedAt: new Date(),
    })
    .where(eq(labs.id, lab.id));
  log.info({ labId: lab.id, runId, logPath }, 'local spawn succeeded');
};
