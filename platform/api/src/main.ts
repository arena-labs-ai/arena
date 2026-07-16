import cors from '@fastify/cors';
import { buildApp } from './app.js';
import { createAwsClients } from './aws.js';
import { loadCatalog } from './catalog.js';
import { loadConfig } from './config.js';
import { createDb, runMigrations } from './db.js';
import { createPollerHealth, startControlPlanePoller } from './poller.js';

const start = async (): Promise<void> => {
  const config = loadConfig();
  await runMigrations(config.databaseUrl);

  const { db } = createDb(config.databaseUrl);
  const aws = createAwsClients(config);
  // Capability menu + size bands, loaded once from the spawner yaml. Fails fast
  // here (before listen) if the trees are missing or malformed.
  const catalog = loadCatalog({
    capabilitiesDir: config.capabilitiesDir,
    labConfigPath: config.labConfigPath,
    constraintsPath: config.constraintsPath,
  });
  // Shared with the poller (which stamps it) and the system-health route (which
  // reads it). Stays `enabled: false` unless the poller actually starts below.
  const pollerHealth = createPollerHealth();
  const app = buildApp(config, db, aws, pollerHealth, catalog);

  await app.register(cors, {
    origin: [config.webOrigin],
    credentials: true,
  });

  // Register lifecycle hooks before listen — Fastify forbids addHook afterwards.
  if (config.controlPlanePollerEnabled && config.arenaControlS3Bucket) {
    const poller = startControlPlanePoller({ db, config, aws, log: app.log }, pollerHealth);
    app.addHook('onClose', (_instance, done) => {
      poller.stop();
      done();
    });
  }

  await app.listen({ host: '0.0.0.0', port: config.apiPort });
};

await start();
