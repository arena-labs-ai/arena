import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.js';

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations');

export const createDb = (databaseUrl: string) => {
  const sql = postgres(databaseUrl, { max: 10 });
  return { db: drizzle(sql, { schema }), sql };
};

export type Db = ReturnType<typeof createDb>['db'];

// The handle passed into a `db.transaction(async tx => …)` callback. Query helpers that must
// run inside a caller's transaction accept `Db | DbTx`.
export type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const runMigrations = async (databaseUrl: string): Promise<void> => {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    await migrate(drizzle(sql), { migrationsFolder });
  } finally {
    await sql.end();
  }
};
