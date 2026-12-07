import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import type { Db } from '../src/db';
import { createLogger } from '../src/logger';
import { deliverHermes } from '../src/services/hermes';
import { verifyHermesSignature } from '../src/security/hermesSignature';

const WEBHOOK_URL = 'http://127.0.0.1:8644/webhooks/gmail-new-email';
const SECRET = 'test-hermes-secret-with-enough-length';

interface ContextRow {
  id: string;
  status: string;
  mailbox_id: string;
  email: string;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: Date;
  body_text: string;
  body_truncated: boolean;
}

function deliveryRow(overrides: Partial<ContextRow> = {}): ContextRow {
  return {
    id: 'delivery-1',
    status: 'pending',
    mailbox_id: '11111111-1111-4111-8111-111111111111',
    email: 'user@example.com',
    gmail_message_id: 'gmail-1',
    sender: 'Alice <alice@example.com>',
    subject: 'Hello',
    snippet: '...',
    received_at: new Date('2026-01-01T00:00:00Z'),
    body_text: 'Full body text',
    body_truncated: false,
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

describe('deliverHermes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs and posts the event, then marks the delivery', async () => {
    const { db, updates } = createDb(deliveryRow());
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 202,
      text: async () => '',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await deliverHermes(
      {
        db,
        logger: createLogger('silent', 'test'),
        webhookUrl: WEBHOOK_URL,
        webhookSecret: SECRET,
        timeoutMs: 1000,
      },
      'delivery-1',
      1,
      5,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string; headers: Record<string, string>; method: string },
    ];
    expect(url).toBe(WEBHOOK_URL);
    expect(init.method).toBe('POST');
    expect(init.headers['x-request-id']).toBe('delivery-1');
    expect(init.headers['x-webhook-timestamp']).toMatch(/^\d+$/);
    expect(
      verifyHermesSignature(
        SECRET,
        init.body,
        Number(init.headers['x-webhook-timestamp']),
        init.headers['x-webhook-signature-v2'],
      ),
    ).toBe(true);

    const payload = JSON.parse(init.body);
    expect(payload.event_type).toBe('message.received');
    expect(payload.deliveryId).toBe('delivery-1');
    expect(payload.mailbox.email).toBe('user@example.com');
    expect(payload.message.id).toBe('gmail-1');
    expect(payload.message.sender).toBe('Alice <alice@example.com>');
    expect(payload.message.subject).toBe('Hello');
    expect(payload.message.receivedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(payload.message.body).toEqual({ text: 'Full body text', truncated: false });
    expect(init.body).toContain('Full body text');

    expect(updates[0].sql).toContain("status = 'delivered'");
    expect(updates[0].params?.[1]).toBe(1);
  });

  it('sends without a signature when no secret is configured', async () => {
    const { db } = createDb(deliveryRow({ body_truncated: true }));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 202,
      text: async () => '',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await deliverHermes(
      {
        db,
        logger: createLogger('silent', 'test'),
        webhookUrl: WEBHOOK_URL,
        timeoutMs: 1000,
      },
      'delivery-1',
      1,
      5,
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(init.headers['x-webhook-signature-v2']).toBeUndefined();
    expect(init.headers['x-webhook-timestamp']).toBeUndefined();

    const payload = JSON.parse(init.body);
    expect(payload.message.body.truncated).toBe(true);
  });

  it('does not resend an already delivered or failed delivery', async () => {
    const { db } = createDb(deliveryRow({ status: 'delivered' }));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await deliverHermes(
      {
        db,
        logger: createLogger('silent', 'test'),
        webhookUrl: WEBHOOK_URL,
        webhookSecret: SECRET,
        timeoutMs: 1000,
      },
      'delivery-1',
      1,
      5,
    );

    expect(fetchMock).not.toHaveBeenCalled();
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
      deliverHermes(
        {
          db,
          logger: createLogger('silent', 'test'),
          webhookUrl: WEBHOOK_URL,
          webhookSecret: SECRET,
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

  it('does not retry an authentication or unknown-route rejection', async () => {
    const { db, updates } = createDb(deliveryRow());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 401,
        text: async () => 'unauthorized',
      })),
    );

    await expect(
      deliverHermes(
        {
          db,
          logger: createLogger('silent', 'test'),
          webhookUrl: WEBHOOK_URL,
          webhookSecret: SECRET,
          timeoutMs: 1000,
        },
        'delivery-1',
        1,
        5,
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(updates[0].params?.[1]).toBe('failed');
    expect(updates[0].params?.[2]).toBe(1);
  });
});