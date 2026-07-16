import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';

// Local dev convenience: load platform/.env so `pnpm db:studio` / `db:generate`
// work without manually exporting DATABASE_URL. An already-set env var wins
// (CI / docker compose), and this no-ops when the file is absent.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (!process.env.DATABASE_URL && existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run drizzle-kit');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './src/migrations',
  dbCredentials: { url: databaseUrl },
  strict: true,
  verbose: true,
});
