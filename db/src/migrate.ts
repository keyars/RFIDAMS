import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const migrationsDir = path.join(rootDir, 'db', 'migrations');

dotenv.config({ path: path.join(rootDir, 'db', '.env') });

const databaseUrl =
  process.env.DATABASE_MIGRATOR_URL ||
  process.env.DATABASE_URL ||
  'postgres://localhost:5432/rfidams';

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const appliedRes = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM public.schema_migrations ORDER BY version ASC',
    );
    const applied = new Map(appliedRes.rows.map((r) => [r.version, r.checksum]));

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort();

    let appliedCount = 0;

    for (const file of files) {
      const fullPath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');

      if (applied.has(file)) {
        const existingChecksum = applied.get(file);
        if (existingChecksum !== checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${file}. Migrations are forward-only; create a new migration instead of editing applied ones.`,
          );
        }
        continue;
      }

      console.log(`Applying ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)',
          [file, checksum],
        );
        await client.query('COMMIT');
        appliedCount++;
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }

    console.log(
      appliedCount === 0
        ? `Database is up to date (${files.length} migrations applied).`
        : `Successfully applied ${appliedCount} migration(s) (${files.length} total).`,
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
