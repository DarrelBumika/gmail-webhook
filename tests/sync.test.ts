import { describe, expect, it, vi } from 'vitest';
import { TokenCipher } from '../src/crypto';
import type { Db } from '../src/db';
import type { GmailGateway, HistoryPage } from '../src/gmail/client';
import { createLogger } from '../src/logger';
import type { Queues } from '../src/queues';
import { syncMailbox } from '../src/services/sync';
import type { MailboxRow } from '../src/services/mailboxes';

const key = Buffer.alloc(32, 5);
const cipher = new TokenCipher(key);

function mailbox(): MailboxRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    owner_id: 'owner-1',
    email: 'user@example.com',
    encrypted_refresh_token: cipher.encrypt('refresh-token'),
    history_id: '100',
    watch_expires_at: new Date('2026-12-31T00:00:00Z'),
    last_synced_at: null,
    status: 'active',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
  };
}

function createDb(row: MailboxRow, queries: Array<{ sql: string; params?: unknown[] }>): Db {
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
    queries.push({ sql, params });

    if (sql === 'select * from mailboxes where id = $1') {
      return { rows: [row], rowCount: 1 };
    }
    if (sql.startsWith('with inserted as')) {
      return {
        rows: [
          {
            message_id: `message-${params?.[1]}`,
            delivery_id: `delivery-${params?.[1]}`,
          },
        ],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 1 };
  });

  return { query } as unknown as Db;
}

function createQueues(): {
  queues: Queues;
  deliveryAdd: ReturnType<typeof vi.fn>;
} {
  const deliveryAdd = vi.fn(async () => ({}));
  return {
    deliveryAdd,
    queues: {
      sync: { add: vi.fn() },
      delivery: { add: deliveryAdd },
      scheduler: { upsertJobScheduler: vi.fn() },
    } as unknown as Queues,
  };
}

function metadata(id: string) {
  return {
    gmailMessageId: id,
    sender: 'Alice <alice@example.com>',
    subject: `Subject ${id}`,
    snippet: `Snippet ${id}`,
    receivedAt: new Date('2026-01-02T00:00:00Z'),
    bodyText: `Body ${id}`,
    bodyTruncated: false,
    isBulk: id === 'bulk',
  };
}

describe('syncMailbox', () => {
  it('pages history, deduplicates ids, and keeps the first-page snapshot', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues, deliveryAdd } = createQueues();

    const listHistory = vi.fn(
      async (
        _token: string,
        _start: string,
        pageToken?: string,
      ): Promise<HistoryPage> => {
        if (!pageToken) {
          return {
            messageIds: ['a', 'b'],
            nextPageToken: 'next',
            historyId: '101',
          };
        }
        return { messageIds: ['b', 'c'], historyId: '102' };
      },
    );
    const getMessage = vi.fn(
      async (_token: string, id: string) => metadata(id),
    );

    const gmail = {
      listHistory,
      getMessage,
      getProfile: vi.fn(),
      listMessagesAfter: vi.fn(),
    } as unknown as GmailGateway;

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'history', inserted: 3 });
    expect(getMessage).toHaveBeenCalledTimes(3);
    expect(deliveryAdd).toHaveBeenCalledTimes(3);

    const insert = queries.find((entry) =>
      entry.sql.startsWith('with inserted as'),
    );
    expect(insert?.params?.[6]).toMatch(/^Body /);
    expect(insert?.params?.[7]).toBe(false);
    expect(insert?.params?.[8]).toBe(false);

    const update = queries.find((entry) =>
      entry.sql.startsWith('update mailboxes'),
    );
    expect(update?.params).toEqual([row.id, '101']);
  });

  it('falls back after a stale history id and reads the profile first', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues, deliveryAdd } = createQueues();

    const listHistory = vi.fn(async () => {
      throw { code: 404 };
    });
    const getProfile = vi.fn(async () => ({
      email: row.email,
      historyId: '200',
    }));
    const listMessagesAfter = vi.fn(async () => ['g1', 'g2']);
    const getMessage = vi.fn(
      async (_token: string, id: string) => metadata(id),
    );

    const gmail = {
      listHistory,
      getProfile,
      listMessagesAfter,
      getMessage,
    } as unknown as GmailGateway;

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'fallback', inserted: 2 });
    expect(listMessagesAfter).toHaveBeenCalledWith(
      expect.any(String),
      row.created_at,
    );
    expect(
      getProfile.mock.invocationCallOrder[0],
    ).toBeLessThan(listMessagesAfter.mock.invocationCallOrder[0]);
    expect(deliveryAdd).toHaveBeenCalledTimes(2);

    const update = queries.find((entry) =>
      entry.sql.startsWith('update mailboxes'),
    );
    expect(update?.params).toEqual([row.id, '200']);
  });

  it('skips inactive mailboxes', async () => {
    const row = { ...mailbox(), status: 'error' };
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues } = createQueues();

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail: {} as GmailGateway,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'skipped', inserted: 0 });
    expect(queries).toHaveLength(1);
  });

  it('skips mailboxes already flagged for reconnect', async () => {
    const row = { ...mailbox(), reconnect_required: true };
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues } = createQueues();
    const listHistory = vi.fn();

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail: { listHistory } as unknown as GmailGateway,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'skipped', inserted: 0 });
    expect(listHistory).not.toHaveBeenCalled();
    expect(queries).toHaveLength(1);
  });

  it('marks the mailbox for reconnect on invalid_grant and stops', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues, deliveryAdd } = createQueues();
    const gmail = {
      listHistory: vi.fn(async () => {
        throw {
          response: {
            data: {
              error: 'invalid_grant',
              error_description: 'Token has been expired or revoked.',
            },
          },
        };
      }),
    } as unknown as GmailGateway;

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'reconnect_required', inserted: 0 });
    expect(deliveryAdd).not.toHaveBeenCalled();

    const update = queries.find((entry) =>
      entry.sql.startsWith('update mailboxes'),
    );
    expect(update?.sql).toContain("status = 'error'");
    expect(update?.sql).toContain('reconnect_required = true');
    expect(update?.params).toEqual([
      row.id,
      'Google refresh token expired or revoked (invalid_grant)',
    ]);
  });

  it('marks reconnect when invalid_grant surfaces while fetching messages', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues, deliveryAdd } = createQueues();
    const gmail = {
      listHistory: vi.fn(async () => ({
        messageIds: ['a'],
        historyId: '101',
      })),
      getMessage: vi.fn(async () => {
        throw { code: 'invalid_grant' };
      }),
    } as unknown as GmailGateway;

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'reconnect_required', inserted: 0 });
    expect(deliveryAdd).not.toHaveBeenCalled();
    expect(
      queries.some(
        (entry) =>
          entry.sql.includes('reconnect_required = true') &&
          entry.params?.[0] === row.id,
      ),
    ).toBe(true);
  });

  it('marks reconnect when the fallback profile read hits invalid_grant', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues } = createQueues();
    const listMessagesAfter = vi.fn();
    const gmail = {
      listHistory: vi.fn(async () => {
        throw { code: 404 };
      }),
      getProfile: vi.fn(async () => {
        throw { message: 'invalid_grant: Token has been expired or revoked.' };
      }),
      listMessagesAfter,
    } as unknown as GmailGateway;

    const result = await syncMailbox(
      {
        db: createDb(row, queries),
        cipher,
        gmail,
        queues,
        logger: createLogger('silent', 'test'),
      },
      row.id,
    );

    expect(result).toEqual({ mode: 'reconnect_required', inserted: 0 });
    expect(listMessagesAfter).not.toHaveBeenCalled();
    expect(
      queries.some((entry) => entry.sql.includes('reconnect_required = true')),
    ).toBe(true);
  });

  it('does not mark reconnect for unrelated Gmail failures', async () => {
    const row = mailbox();
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const { queues } = createQueues();
    const gmail = {
      listHistory: vi.fn(async () => {
        throw { response: { status: 500 } };
      }),
    } as unknown as GmailGateway;

    await expect(
      syncMailbox(
        {
          db: createDb(row, queries),
          cipher,
          gmail,
          queues,
          logger: createLogger('silent', 'test'),
        },
        row.id,
      ),
    ).rejects.toEqual({ response: { status: 500 } });

    expect(
      queries.some((entry) => entry.sql.includes('reconnect_required')),
    ).toBe(false);
  });
});
