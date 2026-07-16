import { z } from 'zod';

const ConfigSchema = z.object({
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),
  apiPort: z.coerce.number().int().positive().default(4000),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  databaseUrl: z.string().min(1),
  // Issuer URL we validate the JWT's `iss` claim against. Must match what
  // Keycloak stamps into tokens (== KC_HOSTNAME, browser-facing in dev).
  oidcIssuer: z.url(),
  // Where the API fetches JWKS. Optional override for dev, where the browser-
  // facing issuer (localhost:8081) is unreachable from inside the api container.
  // Defaults to ${oidcIssuer}/protocol/openid-connect/certs in production.
  oidcJwksUrl: z.url().optional(),
  oidcAudience: z
    .string()
    .default('arena-api')
    .transform((value, ctx) => {
      const audiences = value
        .split(',')
        .map(entry => entry.trim())
        .filter(entry => entry.length > 0);
      if (audiences.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'OIDC_AUDIENCE must list at least one non-empty audience' });
        return z.NEVER;
      }
      return audiences;
    }),
  webOrigin: z.url().default('http://localhost:3000'),
  // When set, the API also serves the built SPA bundle from this directory.
  // Unset in pure-dev (host-side `tsx watch`) where Vite serves the SPA;
  // set in docker compose / production where one container does both jobs.
  webDistPath: z.string().optional(),
  // TODO: drop along with the check in auth.ts once we trust the
  // Keycloak user_profile validator as the sole gate. Defense-in-depth.
  // Mirror the value set in Keycloak's realm user-profile.
  emailAllowlistPattern: z
    .string()
    .min(1)
    .default('^(admin@ares\\.local|.+@example\\.com)$')
    .transform((s, ctx) => {
      try {
        return new RegExp(s);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.addIssue({ code: 'custom', message: `Invalid EMAIL_ALLOWLIST_PATTERN regex: ${message}` });
        return z.NEVER;
      }
    }),
  // AWS control plane wiring. Empty `arenaControlS3Bucket` disables the
  // build/instance endpoints (they return 503) and the background poller,
  // so the API still boots for local dev without AWS credentials.
  awsRegion: z.string().default('us-east-1'),
  arenaPipelineStartFunction: z.string().default('arena-pipeline-start'),
  arenaTerraformFunction: z.string().default('arena-terraform'),
  arenaScoreFunction: z.string().default('arena-score'),
  arenaControlS3Bucket: z.string().default(''),
  controlPlanePollIntervalMs: z.coerce.number().int().positive().default(5000),
  controlPlanePollerEnabled: z.coerce.boolean().default(true),
  // Local dev only: when set (and no control plane is configured), a lab build
  // shells out to the spawner CLI (`arena spawn --local`) on the host instead of the
  // synthetic simulation, so the UI generates a real lab + image locally.
  arenaLocalSpawn: z.coerce.boolean().default(false),
  // Where the spawner project lives (cwd for `arena spawn --local`). Defaults relative
  // to the API's working dir when unset.
  arenaSpawnerDir: z.string().default(''),
  // The spawner capability tree + lab sizing/validity config the API loads at
  // boot to serve the catalog and validate specs. Empty → ../../spawner/...
  // relative to the API cwd (dev); set to the in-image paths in production.
  capabilitiesDir: z.string().default(''),
  labConfigPath: z.string().default(''),
  constraintsPath: z.string().default(''),
  // Incoming-webhook URL that premium ("Go Unlimited") lead requests are posted
  // to. A deploy secret; empty (unset) makes the endpoint no-op with a warning
  // rather than failing.
  premiumLeadSlackWebhook: z.string().default(''),
});

export type Config = z.infer<typeof ConfigSchema>;

export const loadConfig = (): Config =>
  ConfigSchema.parse({
    nodeEnv: process.env.NODE_ENV,
    apiPort: process.env.API_PORT,
    logLevel: process.env.API_LOG_LEVEL,
    databaseUrl: process.env.DATABASE_URL,
    oidcIssuer: process.env.OIDC_ISSUER,
    oidcJwksUrl: process.env.OIDC_JWKS_URL,
    oidcAudience: process.env.OIDC_AUDIENCE,
    webOrigin: process.env.WEB_ORIGIN,
    webDistPath: process.env.WEB_DIST_PATH,
    emailAllowlistPattern: process.env.EMAIL_ALLOWLIST_PATTERN,
    awsRegion: process.env.AWS_REGION,
    arenaPipelineStartFunction: process.env.ARENA_PIPELINE_START_FUNCTION,
    arenaTerraformFunction: process.env.ARENA_TERRAFORM_FUNCTION,
    arenaScoreFunction: process.env.ARENA_SCORE_FUNCTION,
    arenaControlS3Bucket: process.env.ARENA_CONTROL_S3_BUCKET,
    controlPlanePollIntervalMs: process.env.ARENA_POLL_INTERVAL_MS,
    controlPlanePollerEnabled: process.env.ARENA_POLLER_ENABLED,
    arenaLocalSpawn: process.env.ARENA_LOCAL_SPAWN,
    arenaSpawnerDir: process.env.ARENA_SPAWNER_DIR,
    capabilitiesDir: process.env.CAPABILITIES_DIR,
    labConfigPath: process.env.LAB_CONFIG_PATH,
    constraintsPath: process.env.CONSTRAINTS_PATH,
    premiumLeadSlackWebhook: process.env.PREMIUM_LEAD_SLACK_WEBHOOK,
  });
