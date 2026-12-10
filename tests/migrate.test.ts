import { readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/scripts/migrate';

type Session = {
  queries: string[];
  locked: boolean;
  failOn: ((sql: string) => boolean) | null;
};

const state = vi.hoisted(() => ({
  sessions: [] as Session[],
  pools: [] as Array<{ ended: boolean }>,
  applied: new Set<string>(),
  failOn: null as ((sql: string) => boolean) | null,
}));

vi.mock('pg', () => {
  class Pool {
    ended = false;

    constructor() {
      state.pools.push(this);
    }

    async connect() {
      const session: Session = {
        queries: [],
        locked: false,
        failOn: state.failOn,
      };
      state.sessions.push(session);

      return {
        query: async (text: string, params?: unknown[]) => {
          session.queries.push(text);
          const sql = text.trim();

          if (sql.startsWith('select pg_advisory_lock')) {
            session.locked = true;
            return { rows: [true], rowCount: null };
          }
          if (sql.startsWith('select pg_advisory_unlock')) {
            session.locked = false;
            return { rows: [true], rowCount: null };
          }
          if (sql.startsWith('create table if not exists schema_migrations')) {
            return { rows: [], rowCount: null };
          }
          if (sql.startsWith('select 1 from schema_migrations')) {
            const version = params?.[0] as string;
            const done = state.applied.has(version);
            return { rows: done ? [1] : [], rowCount: done ? 1 : 0 };
          }
          if (sql.startsWith('insert into schema_migrations')) {
            state.applied.add(params?.[0] as string);
            return { rows: [], rowCount: 1 };
          }
          if (sql === 'begin' || sql === 'commit' || sql === 'rollback') {
            return { rows: [], rowCount: null };
          }
          if (session.failOn?.(sql)) throw new Error('simulated failure');
          return { rows: [], rowCount: null };
        },
        release: vi.fn(),
      };
    }

    async end() {
      this.ended = true;
    }
  }

  return { Pool };
});

const migrationFiles = () =>
  readdirSync(path.join(process.cwd(), 'migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();

describe('migration runner', () => {
  beforeEach(() => {
    state.sessions.length = 0;
    state.pools.length = 0;
    state.applied.clear();
    state.failOn = null;
    process.env.DATABASE_URL = 'postgres://test';
  });

  it('applies pending migrations once and skips them on a rerun', async () => {
    await main();

    const first = state.sessions[0];
    const files = migrationFiles();
    expect(state.applied).toEqual(new Set(files));
    expect(first.queries.filter((query) => query === 'begin')).toHaveLength(
      files.length,
    );
    expect(first.locked).toBe(false);
    expect(state.pools[0].ended).toBe(true);
    expect(first.queries.indexOf('select pg_advisory_lock($1)')).toBeLessThan(
      first.queries.indexOf('begin'),
    );
    expect(first.queries.at(-1)).toContain('pg_advisory_unlock');

    await main();

    const second = state.sessions[1];
    expect(state.applied.size).toBe(files.length);
    expect(second.queries.filter((query) => query === 'begin')).toHaveLength(0);
    expect(second.queries.filter((query) => query === 'commit')).toHaveLength(0);
    expect(second.queries.at(-1)).toContain('pg_advisory_unlock');
  });

  it('rolls back the failing migration and still releases the lock', async () => {
    state.failOn = (sql) => sql.includes('add column if not exists body_text');

    await expect(main()).rejects.toThrow(/003_message_body\.sql failed/);

    const session = state.sessions[0];
    expect(session.queries.filter((query) => query === 'rollback')).toHaveLength(
      1,
    );
    expect(state.applied.has('001_init.sql')).toBe(true);
    expect(state.applied.has('003_message_body.sql')).toBe(false);
    expect(session.locked).toBe(false);
    expect(state.pools[0].ended).toBe(true);
  });
});