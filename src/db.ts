import { Pool } from 'pg';

export type Db = Pick<Pool, 'query'>;

export function createDb(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}
