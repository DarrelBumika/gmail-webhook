import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { TokenCipher, deriveStateKey } from '../src/crypto';
import { createOAuthState } from '../src/security/state';
import type { Db } from '../src/db';
import type { GmailGateway } from '../src/gmail/client';
import { createLogger } from '../src/logger';
import type { Queues } from '../src/queues';
import type { PubSubVerifier } from '../src/security/pubsub';
import type { MailboxRow } from '../src/services/mailboxes';

const key = Buffer.alloc(32, 3);
const config = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://test',
  REDIS_URL: 'redis://test',
  API_KEY: 'test-api-key-1234567890',
  TOKEN_ENCRYPTION_KEY: key.toString('hex'),
  DEFAULT_OWNER_ID: 'owner-1',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  PUBSUB_TOPIC: 'projects/test/topics/gmail',
  PUBSUB_VERIFY: 'false',
});

const MAILBOX_ID = '11111111-1111-4111-8111-111111111111';
const DELIVERY_ID = '22222222-2222-4222-8222-222222222222';

function mailbox(overrides: Partial<MailboxRow> = {}): MailboxRow {
  return {
    id: MAILBOX_ID,
    owner_id: 'owner-1',
    email: 'user@example.com',
    encrypted_refresh_token: 'encrypted',
    history_id: '100',
    watch_expires_at: new Date('2026-12-31T00:00:00Z'),
    last_synced_at: null,
    target_url: null,
    status: 'active',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function createDb(row: MailboxRow | null): Db {
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();

    if (sql === 'select 1') return { rows: [], rowCount: 0 };
    if (sql.includes('where owner_id = $1 and email = $2')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('order by created_at')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('update mailboxes') && sql.includes('target_url')) {
      const updated = row
        ? { ...row, target_url: (params?.[2] as string | null) ?? null }
        : null;
      return { rows: updated ? [updated] : [], rowCount: updated ? 1 : 0 };
    }
    if (sql.startsWith('select * from mailboxes where id = $1 and owner_id = $2')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('delete from mailboxes')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('insert into mailboxes')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('update deliveries d')) {
      return { rows: [{ id: params?.[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  return { query } as unknown as Db;
}

function createQueues(): {
  queues: Queues;
  syncAdd: ReturnType<typeof vi.fn>;
  deliveryAdd: ReturnType<typeof vi.fn>;
} {
  const syncAdd = vi.fn(async () => ({}));
  const deliveryAdd = vi.fn(async () => ({}));
  return {
    syncAdd,
    deliveryAdd,
    queues: {
      sync: { add: syncAdd },
      delivery: { add: deliveryAdd },
      scheduler: { upsertJobScheduler: vi.fn() },
    } as unknown as Queues,
  };
}

function createGmail(): {
  gmail: GmailGateway;
  stopWatch: ReturnType<typeof vi.fn>;
  revokeToken: ReturnType<typeof vi.fn>;
} {
  const stopWatch = vi.fn(async () => undefined);
  const revokeToken = vi.fn(async () => undefined);
  return {
    stopWatch,
    revokeToken,
    gmail: {
      createAuthUrl: vi.fn(
        (state: string) =>
          `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
      ),
      exchangeCode: vi.fn(),
      getProfile: vi.fn(),
      watch: vi.fn(),
      stopWatch,
      revokeToken,
      listHistory: vi.fn(),
      listMessagesAfter: vi.fn(),
      getMessage: vi.fn(),
    } as unknown as GmailGateway,
  };
}

function build(options: {
  row?: MailboxRow | null;
  verified?: boolean;
}): {
  app: ReturnType<typeof createApp>;
  syncAdd: ReturnType<typeof vi.fn>;
  deliveryAdd: ReturnType<typeof vi.fn>;
  stopWatch: ReturnType<typeof vi.fn>;
  revokeToken: ReturnType<typeof vi.fn>;
  gmail: GmailGateway;
} {
  const { queues, syncAdd, deliveryAdd } = createQueues();
  const { gmail, stopWatch, revokeToken } = createGmail();
  const cipher = new TokenCipher(key);
  const pubsubVerifier: PubSubVerifier = {
    verify: vi.fn(async () => options.verified ?? false),
  };
  const row =
    options.row === undefined
      ? mailbox({
          encrypted_refresh_token: cipher.encrypt('refresh-token'),
        })
      : options.row;

  const app = createApp({
    config,
    db: createDb(row),
    queues,
    gmail,
    cipher,
    pubsubVerifier,
    logger: createLogger('silent', 'test'),
    stateKey: deriveStateKey(key),
    webhookSecretKey: key,
  });

  return { app, syncAdd, deliveryAdd, stopWatch, revokeToken, gmail };
}

function webhookBody(emailAddress = 'user@example.com'): Record<string, unknown> {
  const data = Buffer.from(
    JSON.stringify({ emailAddress, historyId: '999' }),
  ).toString('base64');
  return { message: { data } };
}

describe('app', () => {
  it('serves health', async () => {
    const { app } = build({});
    await request(app).get('/health').expect(200, { status: 'ok' });
  });

  it('requires an API key', async () => {
    const { app } = build({});
    await request(app).get('/mailboxes').expect(401);
    await request(app)
      .get('/mailboxes')
      .set('x-api-key', config.API_KEY)
      .expect(200);
  });

  it('lists mailbox metadata without the token', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/mailboxes')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.mailboxes[0].email).toBe('user@example.com');
    expect(response.body.mailboxes[0].encrypted_refresh_token).toBeUndefined();
  });

  it('rejects an invalid Pub/Sub token', async () => {
    const { app, syncAdd } = build({ verified: false });
    await request(app)
      .post('/webhook/gmail')
      .set('authorization', 'Bearer bad')
      .send(webhookBody())
      .expect(401);
    expect(syncAdd).not.toHaveBeenCalled();
  });

  it('queues a sync for a known mailbox', async () => {
    const { app, syncAdd } = build({ verified: true });
    await request(app)
      .post('/webhook/gmail')
      .set('authorization', 'Bearer good')
      .send(webhookBody())
      .expect(204);

    expect(syncAdd).toHaveBeenCalledWith(
      'sync-mailbox',
      { mailboxId: MAILBOX_ID, reason: 'push' },
      expect.objectContaining({ jobId: `sync:${MAILBOX_ID}` }),
    );
  });

  it('acks but does not queue for an unknown mailbox', async () => {
    const { app, syncAdd } = build({ verified: true, row: null });
    await request(app)
      .post('/webhook/gmail')
      .set('authorization', 'Bearer good')
      .send(webhookBody())
      .expect(204);
    expect(syncAdd).not.toHaveBeenCalled();
  });

  it('rejects malformed Pub/Sub data', async () => {
    const { app } = build({ verified: true });
    await request(app)
      .post('/webhook/gmail')
      .set('authorization', 'Bearer good')
      .send({ message: { data: 'not-json' } })
      .expect(400);
  });

  it('sets a public HTTPS target and returns the signing secret', async () => {
    const { app } = build({});
    const response = await request(app)
      .patch(`/mailboxes/${MAILBOX_ID}`)
      .set('x-api-key', config.API_KEY)
      .send({ targetUrl: 'https://8.8.8.8/hook' })
      .expect(200);

    expect(response.body.mailbox.targetUrl).toBe('https://8.8.8.8/hook');
    expect(response.body.webhookSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('rejects a private target URL', async () => {
    const { app } = build({});
    await request(app)
      .patch(`/mailboxes/${MAILBOX_ID}`)
      .set('x-api-key', config.API_KEY)
      .send({ targetUrl: 'https://127.0.0.1/hook' })
      .expect(400);
  });

  it('retries a delivery', async () => {
    const { app, deliveryAdd } = build({});
    await request(app)
      .post(`/deliveries/${DELIVERY_ID}/retry`)
      .set('x-api-key', config.API_KEY)
      .expect(202);

    expect(deliveryAdd).toHaveBeenCalledWith(
      'deliver',
      { deliveryId: DELIVERY_ID },
      expect.objectContaining({ jobId: expect.stringContaining(DELIVERY_ID) }),
    );
  });

  it('stops the watch, revokes the token, and deletes on disconnect', async () => {
    const { app, stopWatch, revokeToken } = build({});
    await request(app)
      .delete(`/mailboxes/${MAILBOX_ID}`)
      .set('x-api-key', config.API_KEY)
      .expect(204);

    expect(stopWatch).toHaveBeenCalledTimes(1);
    expect(revokeToken).toHaveBeenCalledTimes(1);
  });

  it('connects a mailbox and queues an initial sync', async () => {
    const { app, gmail, syncAdd } = build({});
    vi.mocked(gmail.exchangeCode).mockResolvedValue({
      refreshToken: 'refresh-token',
    });
    vi.mocked(gmail.getProfile).mockResolvedValue({
      email: 'user@example.com',
      historyId: '100',
    });
    vi.mocked(gmail.watch).mockResolvedValue({
      historyId: '100',
      expiration: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    const state = createOAuthState(deriveStateKey(key), 'owner-1');
    const response = await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state })
      .expect(200);

    expect(response.body.mailbox.email).toBe('user@example.com');
    expect(response.body.mailbox.encrypted_refresh_token).toBeUndefined();
    expect(syncAdd).toHaveBeenCalledWith(
      'sync-mailbox',
      { mailboxId: MAILBOX_ID, reason: 'manual' },
      expect.objectContaining({ jobId: `sync:${MAILBOX_ID}` }),
    );
  });

  it('rejects a forged OAuth state before exchanging the code', async () => {
    const { app, gmail } = build({});
    await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state: 'forged' })
      .expect(400);
    expect(gmail.exchangeCode).not.toHaveBeenCalled();
  });
});
