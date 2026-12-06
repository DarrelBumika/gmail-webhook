import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveWebhookSecret } from '../src/crypto';
import type { Db } from '../src/db';
import { createLogger } from '../src/logger';
import type { Queues } from '../src/queues';
import { deliverWebhook } from '../src/services/delivery';
import { verifyLoopbackSignature } from '../src/security/webhookSignature';

const key = Buffer.alloc(32, 9);
const MAILBOX_ID = '11111111-1111-4111-8111-111111111111';

interface ContextRow {
  id: string;
  status: string;
  attempts: number;
  mailbox_id: string;
  email: string;
  target_url: string | null;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: Date;
}

function deliveryRow(overrides: Partial<ContextRow> = {}): ContextRow {
  return {
    id: 'delivery-1',
    status: 'pending',
    attempts: 0,
    mailbox_id: MAILBOX_ID,
    email: 'user@example.com',
    target_url: 'https://8.8.8.8/hook',
    gmail_message_id: 'gmail-1',
    sender: 'Alice <alice@example.com>',
    subject: 'Hello',
    snippet: '...',
    received_at: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function createDb(row: ContextRow): {
  db: Db;
  updates: Array<{ sql: string; params?: unknown[] }>;
} {
  const updates: Array<{ sql: string; params?: unknown[] }> = [];
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (sql.startsWith('select d.id')) {
      return { rows: [row], rowCount: 1 };
    }
    if (sql.startsWith('update deliveries')) {
      updates.push({ sql, params });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as unknown as Db, updates };
}

const queues = {} as Queues;

describe('deliverWebhook', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs and posts the event, then marks the delivery', async () => {
    const { db, updates } = createDb(deliveryRow());
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await deliverWebhook(
      {
        db,
        queues,
        logger: createLogger('silent', 'test'),
        webhookSecretKey: key,
        timeoutMs: 1000,
      },
      'delivery-1',
      1,
      5,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      URL,
      { body: string; headers: Record<string, string> },
    ];
    const secret = deriveWebhookSecret(key, MAILBOX_ID);
    expect(
      verifyLoopbackSignature(
        secret,
        init.body,
        Number(init.headers['x-webhook-timestamp']),
        init.headers['x-webhook-signature'],
      ),
    ).toBe(true);
    expect(JSON.parse(init.body).event).toBe('message.received');

    expect(updates[0].sql).toContain("status = 'delivered'");
    expect(updates[0].params?.[1]).toBe(1);
  });

  it('marks the delivery failed after the final attempt', async () => {
    const { db, updates } = createDb(deliveryRow());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        text: async () => 'boom',
      })),
    );

    await expect(
      deliverWebhook(
        {
          db,
          queues,
          logger: createLogger('silent', 'test'),
          webhookSecretKey: key,
          timeoutMs: 1000,
        },
        'delivery-1',
        5,
        5,
      ),
    ).rejects.toThrow(/500/);

    expect(updates[0].params?.[1]).toBe('failed');
    expect(updates[0].params?.[2]).toBe(5);
    expect(updates[0].params?.[4]).toBeNull();
  });

  it('does not send when the target URL is missing', async () => {
    const { db, updates } = createDb(deliveryRow({ target_url: null }));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      deliverWebhook(
        {
          db,
          queues,
          logger: createLogger('silent', 'test'),
          webhookSecretKey: key,
          timeoutMs: 1000,
        },
        'delivery-1',
        1,
        5,
      ),
    ).rejects.toThrow(/no target URL/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(updates[0].params?.[1]).toBe('pending');
  });
});
