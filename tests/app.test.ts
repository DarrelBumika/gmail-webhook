import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app';
import { TokenCipher, deriveStateKey } from '../src/crypto';
import type { Db } from '../src/db';
import type { GmailGateway } from '../src/gmail/client';
import { createLogger } from '../src/logger';
import type { Queues } from '../src/queues';
import { createOAuthState } from '../src/security/state';
import {
  MAX_ATTEMPTS,
  type ThrottleStore,
} from '../src/security/throttle';
import type { PubSubVerifier } from '../src/security/pubsub';
import type { AiClient } from '../src/services/ai';
import type { DiscordClient } from '../src/services/discord';
import type { MailboxRow } from '../src/services/mailboxes';
import { createRuntimeConfigProvider } from '../src/runtime-config';
import type { SettingsRow } from '../src/services/settings';
import { configEnv, createMemoryThrottle, testConfig } from './support';

const key = Buffer.alloc(32, 3);
const config = testConfig();
const cipher = new TokenCipher(key);

const MAILBOX_ID = '11111111-1111-4111-8111-111111111111';
const DELIVERY_ID = '22222222-2222-4222-8222-222222222222';

function mailbox(overrides: Partial<MailboxRow> = {}): MailboxRow {
  return {
    id: MAILBOX_ID,
    owner_id: 'owner-1',
    email: 'user@example.com',
    encrypted_refresh_token: cipher.encrypt('refresh-token'),
    history_id: '100',
    watch_expires_at: new Date('2026-12-31T00:00:00Z'),
    last_synced_at: null,
    status: 'active',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function settingsRow(overrides: Partial<SettingsRow> = {}): SettingsRow {
  return {
    system_prompt: 'System',
    user_prompt_template: 'Subject: {subject}\n{body}',
    temperature: '0.2',
    enabled: true,
    version: 1,
    updated_at: new Date(),
    ...overrides,
  };
}

const runtimeRow = {
  google_client_id: null,
  google_client_secret: null,
  pubsub_topic: null,
  pubsub_audience: null,
  pubsub_service_account: null,
  ai_base_url: null,
  ai_api_key: null,
  ai_model: null,
  ai_timeout_ms: null,
  ai_daily_cap: null,
  discord_bot_token: null,
  discord_channel_id: null,
  discord_timeout_ms: null,
  discord_max_chunks: null,
  public_base_url: null,
  message_body_max_chars: null,
  updated_at: new Date(),
};

const statsRow = {
  messagesTotal: 12,
  messagesLast24h: 3,
  pending: 1,
  delivered: 8,
  failed: 2,
  skipped: 1,
};

const deliveryRow = {
  id: DELIVERY_ID,
  status: 'failed',
  failed_stage: 'discord',
  attempts: 5,
  last_error: 'Discord 500',
  ai_decision: 'notify',
  ai_reason: 'Important',
  discord_message_id: null,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
  message_id: 'message-1',
  subject: 'Hello',
  sender: 'Alice',
  received_at: new Date('2026-01-01T00:00:00Z'),
  mailbox_email: 'user@example.com',
  total: 1,
};

function createDb(
  options: {
    row?: MailboxRow | null;
    deliveryDetail?: Record<string, unknown> | null;
    settings?: SettingsRow;
  } = {},
): Db {
  const row = options.row === undefined ? mailbox() : options.row;

  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();

    if (sql.startsWith('select google_client_id') && sql.includes('from runtime_config')) {
      return { rows: [runtimeRow], rowCount: 1 };
    }
    if (sql.startsWith('update runtime_config')) {
      const assignments = [...sql.matchAll(/(\w+) = \$\d+/g)].map((match) => ({
        column: match[1],
        index: Number(match[0].match(/\$(\d+)/)?.[1]) - 1,
      }));
      for (const assignment of assignments) {
        (runtimeRow as unknown as Record<string, unknown>)[assignment.column] =
          params?.[assignment.index];
      }
      return { rows: [runtimeRow], rowCount: 1 };
    }
    if (sql === 'select 1') return { rows: [], rowCount: 0 };
    if (sql.startsWith('insert into settings')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('select system_prompt')) {
      return { rows: [options.settings ?? settingsRow()], rowCount: 1 };
    }
    if (sql.startsWith('update settings')) {
      return {
        rows: [
          settingsRow({
            system_prompt: String(params?.[0]),
            user_prompt_template: String(params?.[1]),
            temperature: String(params?.[2]),
            enabled: params?.[3] as boolean,
            version: 2,
          }),
        ],
        rowCount: 1,
      };
    }
    if (sql.includes('where owner_id = $1 and email = $2')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('order by created_at asc')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (
      sql.startsWith('select * from mailboxes where id = $1 and owner_id = $2')
    ) {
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
    if (sql.startsWith('select (select count(*)')) {
      return { rows: [statsRow], rowCount: 1 };
    }
    if (sql.startsWith('select m.id, m.gmail_message_id')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('select d.id, d.status')) {
      return { rows: [deliveryRow], rowCount: 1 };
    }
    if (sql.startsWith('select d.*')) {
      const detail = options.deliveryDetail ?? null;
      return { rows: detail ? [detail] : [], rowCount: detail ? 1 : 0 };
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
  const getJobCounts = vi.fn(async () => ({
    waiting: 1,
    active: 0,
    delayed: 0,
    failed: 0,
  }));

  return {
    syncAdd,
    deliveryAdd,
    queues: {
      sync: { add: syncAdd, getJobCounts },
      delivery: { add: deliveryAdd, getJobCounts },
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
        async (state: string) =>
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

function createAi(): AiClient {
  return {
    analyze: vi.fn(async () => ({
      notify: true,
      message: 'Post this',
      reason: 'Important',
      raw: { notify: true },
    })),
  } as unknown as AiClient;
}

function createDiscord(): DiscordClient {
  return {
    post: vi.fn(async () => 'message-1'),
    getBot: vi.fn(async () => ({ id: 'bot-1', username: 'gmail-bot' })),
    getChannel: vi.fn(async () => ({
      id: '123456789012345678',
      name: 'inbox',
    })),
  } as unknown as DiscordClient;
}

function build(options: {
  row?: MailboxRow | null;
  verified?: boolean;
  deliveryDetail?: Record<string, unknown> | null;
  settings?: SettingsRow;
  config?: ReturnType<typeof testConfig>;
  throttle?: ThrottleStore;
} = {}) {
  const { queues, syncAdd, deliveryAdd } = createQueues();
  const { gmail, stopWatch, revokeToken } = createGmail();
  const ai = createAi();
  const discord = createDiscord();
  const pubsubVerifier: PubSubVerifier = {
    verify: vi.fn(async () => options.verified ?? false),
  };

  const db = createDb(options);
  const runtime = createRuntimeConfigProvider({
    db,
    cipher,
    env: configEnv(options.config ?? config),
    ttlMs: 0,
  });

  const app = createApp({
    config: options.config ?? config,
    runtime,
    db,
    queues,
    gmail,
    ai,
    aiBudget: {
      consume: vi.fn(async () => ({ allowed: true, used: 1 })),
      usedToday: vi.fn(async () => 4),
    },
    discord,
    cipher,
    pubsubVerifier,
    logger: createLogger('silent', 'test'),
    stateKey: deriveStateKey(key),
    throttle: options.throttle ?? createMemoryThrottle(),
  });

  return {
    app,
    syncAdd,
    deliveryAdd,
    stopWatch,
    revokeToken,
    gmail,
    ai,
    discord,
  };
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
    await request(app).get('/settings').expect(401);
    await request(app)
      .get('/mailboxes')
      .set('x-api-key', config.API_KEY)
      .expect(200);
  });

  it('accepts a dashboard session cookie after login', async () => {
    const { app } = build({});
    const login = await request(app)
      .post('/dashboard/api/login')
      .send({ password: config.DASHBOARD_PASSWORD })
      .expect(200);

    const setCookie = login.headers['set-cookie'] as unknown as string[];
    expect(setCookie?.[0]).toContain('gmail_dashboard_session=');
    const cookie = String(setCookie[0]).split(';')[0] ?? '';

    await request(app).get('/mailboxes').set('cookie', cookie).expect(200);

    const session = await request(app)
      .get('/dashboard/api/session')
      .set('cookie', cookie)
      .expect(200);
    expect(session.body.authenticated).toBe(true);
  });

  it('rejects a wrong dashboard password', async () => {
    const { app } = build({});
    await request(app)
      .post('/dashboard/api/login')
      .send({ password: 'not-the-password' })
      .expect(401);
  });

  it('treats a malformed session cookie as unauthenticated', async () => {
    const { app } = build({});
    await request(app)
      .get('/mailboxes')
      .set('cookie', 'gmail_dashboard_session=%')
      .expect(401);
  });

  it('throttles repeated dashboard login failures through the shared store', async () => {
    const throttle = createMemoryThrottle();
    const first = build({ throttle });
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await request(first.app)
        .post('/dashboard/api/login')
        .send({ password: 'not-the-password' })
        .expect(401);
    }
    await request(first.app)
      .post('/dashboard/api/login')
      .send({ password: config.DASHBOARD_PASSWORD })
      .expect(429);

    const restarted = build({ throttle });
    await request(restarted.app)
      .post('/dashboard/api/login')
      .send({ password: config.DASHBOARD_PASSWORD })
      .expect(429);
  });

  it('throttles repeated API key failures', async () => {
    const { app } = build({});
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await request(app)
        .get('/mailboxes')
        .set('x-api-key', `wrong-key-${attempt}`)
        .expect(401);
    }
    await request(app)
      .get('/mailboxes')
      .set('x-api-key', 'wrong-key-again')
      .expect(429);
    await request(app)
      .get('/mailboxes')
      .set('x-api-key', config.API_KEY)
      .expect(429);
  });

  it('reports a dashboard login that is not configured', async () => {
    const { app } = build({
      config: testConfig({
        DASHBOARD_PASSWORD: '',
        DASHBOARD_SESSION_SECRET: '',
      }),
    });

    await request(app)
      .post('/dashboard/api/login')
      .send({ password: 'anything-goes' })
      .expect(503);
    await request(app).get('/mailboxes').expect(401);
  });

  it('clears the dashboard session on logout', async () => {
    const { app } = build({});
    const login = await request(app)
      .post('/dashboard/api/login')
      .send({ password: config.DASHBOARD_PASSWORD })
      .expect(200);
    const setCookie = login.headers['set-cookie'] as unknown as string[];
    const cookie = String(setCookie?.[0]).split(';')[0] ?? '';

    await request(app).get('/mailboxes').set('cookie', cookie).expect(200);

    const logout = await request(app)
      .post('/dashboard/api/logout')
      .set('cookie', cookie)
      .expect(204);

    const setCookieOut = logout.headers['set-cookie'] as unknown as string[];
    expect(setCookieOut?.[0]).toContain('gmail_dashboard_session=');

    await request(app).get('/mailboxes').set('cookie', cookie).expect(401);
  });

  it('reports an unauthenticated dashboard session', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/dashboard/api/session')
      .expect(200);
    expect(response.body.authenticated).toBe(false);
  });

  it('serves the built dashboard with a client-route fallback', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-dist-'));
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><title>dashboard-shell</title>',
    );

    try {
      const { app } = build({
        config: testConfig({
          DASHBOARD_DIST: path.relative(process.cwd(), dir),
        }),
      });
      await request(app).get('/dashboard/').expect(200).expect(/dashboard-shell/);
      await request(app)
        .get('/dashboard/activity')
        .expect(200)
        .expect(/dashboard-shell/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it('surfaces reconnect state for a mailbox with a revoked token', async () => {
    const { app } = build({
      row: mailbox({
        status: 'error',
        reconnect_required: true,
        reconnect_reason: 'Google refresh token expired or revoked (invalid_grant)',
      }),
    });
    const response = await request(app)
      .get('/mailboxes')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.mailboxes[0].reconnectRequired).toBe(true);
    expect(response.body.mailboxes[0].reconnectReason).toContain('invalid_grant');
    expect(response.body.mailboxes[0].status).toBe('error');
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
      expect.objectContaining({ jobId: `sync-${MAILBOX_ID}` }),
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

  it('acks and drops malformed Pub/Sub data', async () => {
    const { app, syncAdd } = build({ verified: true });
    await request(app)
      .post('/webhook/gmail')
      .set('authorization', 'Bearer good')
      .send({ message: { data: 'not-json' } })
      .expect(204);
    expect(syncAdd).not.toHaveBeenCalled();
  });

  it('queues a resync from the dashboard', async () => {
    const { app, syncAdd } = build({});
    await request(app)
      .post(`/mailboxes/${MAILBOX_ID}/resync`)
      .set('x-api-key', config.API_KEY)
      .expect(202);

    expect(syncAdd).toHaveBeenCalledWith(
      'sync-mailbox',
      { mailboxId: MAILBOX_ID, reason: 'manual' },
      expect.anything(),
    );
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
      .expect(302);

    expect(response.headers.location).toContain('/dashboard');
    expect(response.headers.location).toContain('connected=');
    expect(syncAdd).toHaveBeenCalledWith(
      'sync-mailbox',
      { mailboxId: MAILBOX_ID, reason: 'manual' },
      expect.objectContaining({ jobId: `sync-${MAILBOX_ID}` }),
    );
  });

  it('returns to the dashboard after OAuth when configured', async () => {
    const { app, gmail } = build({
      config: testConfig({ DASHBOARD_URL: 'http://localhost:3001/dashboard' }),
    });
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
      .expect(302);

    expect(response.headers.location).toContain('localhost:3001/dashboard');
    expect(response.headers.location).toContain('connected=');
  });

  it('rejects a forged OAuth state before exchanging the code', async () => {
    const { app, gmail } = build({});
    const response = await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state: 'forged' })
      .expect(302);

    expect(response.headers.location).toContain('error=invalid_state');
    expect(gmail.exchangeCode).not.toHaveBeenCalled();
  });

  it('rejects a replayed OAuth state', async () => {
    const { app, gmail } = build({});
    vi.mocked(gmail.exchangeCode).mockResolvedValue({
      refreshToken: 'refresh-token',
    });
    const state = createOAuthState(deriveStateKey(key), 'owner-1');
    await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state })
      .expect(302);

    const replay = await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state })
      .expect(302);

    expect(replay.headers.location).toContain('error=invalid_state');
    expect(gmail.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it('redirects with an error when OAuth mailbox setup fails', async () => {
    const { app, gmail } = build({});
    vi.mocked(gmail.exchangeCode).mockResolvedValue({
      refreshToken: 'refresh-token',
    });
    vi.mocked(gmail.getProfile).mockRejectedValue(new Error('profile failed'));
    const state = createOAuthState(deriveStateKey(key), 'owner-1');

    const response = await request(app)
      .get('/auth/google/callback')
      .query({ code: 'auth-code', state })
      .expect(302);

    expect(response.headers.location).toContain('error=oauth_setup_failed');
  });

  it('reads settings', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/settings')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.settings.systemPrompt).toBe('System');
    expect(response.body.settings.model).toBe('test-model');
  });

  it('updates settings', async () => {
    const { app } = build({});
    const response = await request(app)
      .put('/settings')
      .set('x-api-key', config.API_KEY)
      .send({
        systemPrompt: 'New system',
        userPromptTemplate: 'Subject: {subject}',
        model: 'other-model',
        temperature: 0.1,
        discordChannelId: '999999999999999999',
        enabled: false,
      })
      .expect(200);

    expect(response.body.settings.systemPrompt).toBe('New system');
    expect(response.body.settings.enabled).toBe(false);
  });

  it('rejects invalid settings', async () => {
    const { app } = build({});
    await request(app)
      .put('/settings')
      .set('x-api-key', config.API_KEY)
      .send({
        systemPrompt: 'New system',
        userPromptTemplate: 'Body: {body}',
        model: null,
        temperature: 3,
        discordChannelId: null,
        enabled: true,
      })
      .expect(400);
  });

  it('dry-runs the prompt without posting', async () => {
    const { app, ai, discord } = build({});
    const response = await request(app)
      .post('/ai/test')
      .set('x-api-key', config.API_KEY)
      .send({ sender: 'Alice', subject: 'Hello', body: 'Body text' })
      .expect(200);

    expect(response.body.decision.notify).toBe(true);
    expect(ai.analyze).toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
  });

  it('reports Discord status', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/discord/status')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.ok).toBe(true);
    expect(response.body.bot.username).toBe('gmail-bot');
    expect(response.body.channel.name).toBe('inbox');
  });

  it('sends a Discord test message', async () => {
    const { app, discord } = build({});
    const response = await request(app)
      .post('/discord/test')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.messageId).toBe('message-1');
    expect(discord.post).toHaveBeenCalled();
  });

  it('lists deliveries with a status filter', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/deliveries')
      .query({ status: 'failed' })
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.total).toBe(1);
    expect(response.body.deliveries[0].status).toBe('failed');
  });

  it('returns a delivery detail or 404', async () => {
    const detail = { ...deliveryRow, body_text: 'Body text' };
    const { app } = build({ deliveryDetail: detail });
    const response = await request(app)
      .get(`/deliveries/${DELIVERY_ID}`)
      .set('x-api-key', config.API_KEY)
      .expect(200);
    expect(response.body.delivery.body_text).toBe('Body text');

    const missing = build({ deliveryDetail: null });
    await request(missing.app)
      .get(`/deliveries/${DELIVERY_ID}`)
      .set('x-api-key', config.API_KEY)
      .expect(404);
  });

  it('reports stats and queue counts', async () => {
    const { app } = build({});
    const response = await request(app)
      .get('/stats')
      .set('x-api-key', config.API_KEY)
      .expect(200);

    expect(response.body.delivered).toBe(8);
    expect(response.body.aiBudget).toEqual({ usedToday: 4, dailyCap: 200 });
    expect(response.body.queues.delivery.waiting).toBe(1);
  });
});
