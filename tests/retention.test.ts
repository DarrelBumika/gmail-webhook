import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db';
import { createLogger } from '../src/logger';
import { registerSchedules, type Queues } from '../src/queues';
import { purgeExpiredMessages } from '../src/services/retention';

const logger = createLogger('silent', 'test');

describe('purgeExpiredMessages', () => {
  it('deletes messages older than the retention window', async () => {
    const query = vi.fn(
      async (_text: string, _params?: unknown[]) => ({ rows: [], rowCount: 7 }),
    );
    const result = await purgeExpiredMessages(
      { db: { query } as unknown as Db, logger },
      30,
    );

    expect(result).toEqual({ messagesDeleted: 7 });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql.replace(/\s+/g, ' ').trim().toLowerCase()).toBe(
      "delete from messages where created_at < now() - ($1::int * interval '1 day')",
    );
    expect(params).toEqual([30]);
  });

  it('does nothing when retention is disabled', async () => {
    const query = vi.fn();
    const result = await purgeExpiredMessages(
      { db: { query } as unknown as Db, logger },
      0,
    );

    expect(result).toEqual({ messagesDeleted: 0 });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('retention schedule', () => {
  it('registers the purge cron on the scheduler queue', async () => {
    const upsertJobScheduler = vi.fn(async () => undefined);
    const queues = {
      scheduler: { upsertJobScheduler },
    } as unknown as Queues;

    await registerSchedules(queues, {
      WATCH_RENEW_CRON: '0 3 * * *',
      FALLBACK_SYNC_CRON: '*/15 * * * *',
      DELIVERY_SWEEP_CRON: '*/15 * * * *',
      RETENTION_PURGE_CRON: '30 3 * * *',
    });

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'retention-purge',
      { pattern: '30 3 * * *' },
      { name: 'retention-purge', data: { name: 'retention-purge' } },
    );
  });
});
