import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import { Pool } from 'pg';

// Arbitrary application-wide lock id. Serializes concurrent migration runners
// (e.g. several Railpack/Railway replicas booting at once).
const MIGRATION_LOCK_ID = 728_191_337;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  let locked = false;
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    locked = true;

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
      } catch (error) {
        await client.query('rollback');
        throw new Error(`migration ${file} failed: ${String(error)}`);
      }
    }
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

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
