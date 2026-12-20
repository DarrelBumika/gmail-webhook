import { describe, expect, it, vi } from 'vitest';
import {
  getDeliveryDetail,
  getStats,
  listDeliveries,
  listMessages,
} from '../src/services/messages';
import type { Db } from '../src/db';

function createDb(rows: unknown[] = []): { db: Db; calls: Array<[string, unknown[]]> } {
  const calls: Array<[string, unknown[]]> = [];
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    calls.push([text, params ?? []]);
    return { rows, rowCount: rows.length };
  });
  return { db: { query } as unknown as Db, calls };
}

describe('owner scoping', () => {
  it('scopes listMessages to the owner', async () => {
    const { db, calls } = createDb();

    await listMessages(db, 'owner-1', { limit: 50, offset: 0 });

    expect(calls[0][0]).toContain('where mb.owner_id = $1');
    expect(calls[0][1]).toEqual(['owner-1', 50, 0]);
  });

  it('scopes listDeliveries to the owner', async () => {
    const { db, calls } = createDb();

    await listDeliveries(db, 'owner-1', { limit: 50, offset: 0 });

    expect(calls[0][0]).toContain('and mb.owner_id = $2');
    expect(calls[0][1]).toEqual([null, 'owner-1', 50, 0]);
  });

  it('scopes getDeliveryDetail to the owner', async () => {
    const { db, calls } = createDb();

    await getDeliveryDetail(db, 'owner-1', 'delivery-1');

    expect(calls[0][0]).toContain('and mb.owner_id = $2');
    expect(calls[0][1]).toEqual(['delivery-1', 'owner-1']);
  });

  it('scopes getStats to the owner', async () => {
    const { db, calls } = createDb();

    await getStats(db, 'owner-1');

    expect(calls[0][0]).toContain('where mb.owner_id = $1');
    expect(calls[0][1]).toEqual(['owner-1']);
  });
});
