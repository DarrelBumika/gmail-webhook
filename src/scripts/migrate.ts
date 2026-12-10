import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';

// Arbitrary application-wide lock id. Serializes concurrent migration runners
// (e.g. several API processes booting at once).
const MIGRATION_LOCK_ID = 728_191_337;

export async function applyPendingMigrations(client: PoolClient): Promise<number> {
  await client.query(`
    create table if not exists schema_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const directory = path.join(process.cwd(), 'migrations');
  const files = (await readdir(directory))
    .filter((file) => file.endsWith('.sql'))
    .sort();

  let applied = 0;
  for (const file of files) {
    const { rowCount } = await client.query(
      'select 1 from schema_migrations where version = $1',
      [file],
    );
    if (rowCount) {
      console.log(`skip ${file}`);
      continue;
    }

    const sql = await readFile(path.join(directory, file), 'utf8');
    await client.query('begin');
    try {
      await client.query(sql);
      await client.query(
        'insert into schema_migrations (version) values ($1)',
        [file],
      );
      await client.query('commit');
      console.log(`applied ${file}`);
      applied += 1;
    } catch (error) {
      await client.query('rollback');
      throw new Error(`migration ${file} failed: ${String(error)}`);
    }
  }

  if (applied === 0) console.log('no pending migrations');
  return applied;
}

export async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  let locked = false;
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    locked = true;

    await applyPendingMigrations(client);
  } finally {
    if (locked) {
      await client
        .query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_ID])
        .catch(() => undefined);
    }
    client.release();
    await pool.end();
  }
}

// Run only when executed as a script (tsx/src or the compiled dist), so tests
// can import applyPendingMigrations without starting a runner.
if (require.main === module) {
  main().catch((error) => {
    console.error(
      `migration failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
