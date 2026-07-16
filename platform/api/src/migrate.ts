import { loadConfig } from './config.js';
import { runMigrations } from './db.js';

const config = loadConfig();
await runMigrations(config.databaseUrl);
