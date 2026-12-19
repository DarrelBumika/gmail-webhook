import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { TokenCipher, deriveStateKey } from '../src/crypto';
import { createApp } from '../src/app';
import type { Db } from '../src/db';
import { createLogger } from '../src/logger';
import { applyConfigPatch } from '../src/services/config-store';
import { createAiClient } from '../src/services/ai';
import { createDiscordClient } from '../src/services/discord';
import {
  applyRuntimeOverrides,
  createRuntimeConfigProvider,
  resolveRuntime,
  type RuntimeRow,
} from '../src/runtime-config';
import { configEnv, createMemoryThrottle, jsonResponse, testConfig } from './support';
import type { Queues } from '../src/queues';
import type { GmailGateway } from '../src/gmail/client';
import type { LookupHost } from '../src/security/outbound';

const key = Buffer.alloc(32, 11);
const cipher = new TokenCipher(key);
const config = testConfig();
const stateKey = deriveStateKey(key);

const emptyRow: RuntimeRow = {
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

const settingsRow = {
  system_prompt: 'System',
  user_prompt_template: 'Subject: {subject}\n{body}',
  temperature: '0.2',
  enabled: true,
  version: 1,
  updated_at: new Date(),
};

function createMemoryDb(initial: RuntimeRow) {
  const state = { row: { ...initial, updated_at: new Date() } };
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (sql.startsWith('select google_client_id') && sql.includes('from runtime_config')) {
      return { rows: [state.row], rowCount: 1 };
    }
    if (sql.startsWith('update runtime_config')) {
      const assignments = [...sql.matchAll(/(\w+) = \$\d+/g)].map((match) => ({
        column: match[1],
        index: Number(match[0].match(/\$(\d+)/)?.[1]) - 1,
      }));
      for (const assignment of assignments) {
        (state.row as unknown as Record<string, unknown>)[assignment.column] =
          params?.[assignment.index];
      }
      return { rows: [state.row], rowCount: 1 };
    }
    if (sql.startsWith('insert into settings')) return { rows: [], rowCount: 1 };
    if (sql.startsWith('select system_prompt')) {
      return { rows: [settingsRow], rowCount: 1 };
    }
    if (sql.startsWith('update mailboxes')) {
      return { rows: [{ id: 'mailbox-1' }], rowCount: 1 };
    }
    if (sql.startsWith('select id, email, encrypted_refresh_token')) {
      return {
        rows: [
          {
            id: 'mailbox-1',
            email: 'user@example.com',
            encrypted_refresh_token: cipher.encrypt('refresh-token'),
          },
        ],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as unknown as Db, state };
}

function createMemoryDbWithRuntime(initial: RuntimeRow) {
  const created = createMemoryDb(initial);
  const runtime = createRuntimeConfigProvider({
    db: created.db,
    cipher,
    env: configEnv(config),
    ttlMs: 0,
  });
  return { ...created, runtime };
}

function createQueues(): Queues {
  return {
    sync: { add: vi.fn(async () => ({})) },
    delivery: { add: vi.fn(async () => ({})) },
    scheduler: { upsertJobScheduler: vi.fn() },
  } as unknown as Queues;
}

function createGmail(): GmailGateway {
  return {
    createAuthUrl: vi.fn(async () => 'https://accounts.google.com/o/oauth2/v2/auth'),
    exchangeCode: vi.fn(),
    getProfile: vi.fn(),
    watch: vi.fn(async () => ({ expiration: new Date('2027-01-01T00:00:00Z') })),
    stopWatch: vi.fn(),
    revokeToken: vi.fn(),
    listHistory: vi.fn(),
    listMessagesAfter: vi.fn(),
    getMessage: vi.fn(),
  } as unknown as GmailGateway;
}

function createAppWithRuntime(
  row: RuntimeRow,
  appConfig = config,
  lookupHost?: LookupHost,
) {
  const { db, state } = createMemoryDb(row);
  const runtime = createRuntimeConfigProvider({
    db,
    cipher,
    env: configEnv(appConfig),
    ttlMs: 0,
  });
  const app = createApp({
    config: appConfig,
    runtime,
    db,
    queues: createQueues(),
    gmail: createGmail(),
    ai: createAiClient(runtime),
    aiBudget: {
      consume: vi.fn(async () => ({ allowed: true, used: 1 })),
      usedToday: vi.fn(async () => 0),
    },
    discord: createDiscordClient(runtime),
    cipher,
    pubsubVerifier: { verify: vi.fn(async () => true) },
    logger: createLogger('silent', 'test'),
    stateKey,
    throttle: createMemoryThrottle(),
    lookupHost,
  });
  return { app, db, state, runtime };
}

async function login(app: any): Promise<string> {
  const response = await request(app)
    .post('/dashboard/api/login')
    .send({ password: config.DASHBOARD_PASSWORD })
    .expect(200);
  const cookies = response.headers['set-cookie'] as unknown as string[];
  return cookies[0];
}

describe('runtime config precedence', () => {
  it('uses the database value over the environment', () => {
    const runtime = resolveRuntime(
      {
        ...emptyRow,
        ai_model: 'db-model',
        ai_base_url: 'https://db.example/v1',
        public_base_url: 'https://db.example',
      },
      configEnv(config),
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );

    expect(runtime.ai.model).toBe('db-model');
    expect(runtime.sources.aiModel).toBe('database');
    expect(runtime.ai.baseUrl).toBe('https://db.example/v1');
    expect(runtime.publicBaseUrl).toBe('https://db.example');
    expect(runtime.google.redirectUri).toBe(
      'https://db.example/auth/google/callback',
    );
    expect(runtime.pubsub.pushEndpoint).toBe('https://db.example/webhook/gmail');
    expect(runtime.dashboardUrl).toBe('https://db.example/dashboard');
  });

  it('falls back to the environment when the row is empty', () => {
    const runtime = resolveRuntime(
      emptyRow,
      configEnv(config),
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );

    expect(runtime.ai.model).toBe('test-model');
    expect(runtime.sources.aiModel).toBe('environment');
    expect(runtime.ai.baseUrl).toBe('https://api.openai.com/v1');
  });

  it('reads PUBLIC_BASE_URL from the environment and derives URLs from it', () => {
    const runtime = resolveRuntime(
      emptyRow,
      {
        ...configEnv(config),
        PUBLIC_BASE_URL: 'https://bridge.example/some/path',
        PUBSUB_AUDIENCE: undefined,
      },
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );

    expect(runtime.publicBaseUrl).toBe('https://bridge.example');
    expect(runtime.sources.publicBaseUrl).toBe('environment');
    expect(runtime.google.redirectUri).toBe(
      'https://bridge.example/auth/google/callback',
    );
    expect(runtime.pubsub.pushEndpoint).toBe(
      'https://bridge.example/webhook/gmail',
    );
    expect(runtime.pubsub.audience).toBe(
      'https://bridge.example/webhook/gmail',
    );
    expect(runtime.sources.pubsubAudience).toBe('derived');
    expect(runtime.dashboardUrl).toBe('https://bridge.example/dashboard');
    expect(runtime.sources.dashboardUrl).toBe('derived');
  });

  it('lets an explicit PUBSUB_AUDIENCE env beat the derived audience', () => {
    const env = {
      ...configEnv(config),
      PUBLIC_BASE_URL: 'https://bridge.example',
      PUBSUB_AUDIENCE: 'https://custom.example/webhook/gmail',
    };
    const runtime = resolveRuntime(
      emptyRow,
      env,
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );

    expect(runtime.pubsub.audience).toBe(
      'https://custom.example/webhook/gmail',
    );
    expect(runtime.sources.pubsubAudience).toBe('environment');

    const patched = applyRuntimeOverrides(runtime, {
      publicBaseUrl: 'https://other.example',
    });
    expect(patched.pubsub.audience).toBe(
      'https://custom.example/webhook/gmail',
    );
    expect(patched.sources.pubsubAudience).toBe('environment');
  });

  it('applies built-in defaults when nothing is configured', () => {
    const runtime = resolveRuntime(
      emptyRow,
      {},
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );

    expect(runtime.ai.baseUrl).toBe('https://api.openai.com/v1');
    expect(runtime.ai.timeoutMs).toBe(30_000);
    expect(runtime.ai.dailyCap).toBe(200);
    expect(runtime.sources.aiDailyCap).toBe('default');
    expect(runtime.discord.timeoutMs).toBe(10_000);
    expect(runtime.discord.maxChunks).toBe(3);
    expect(runtime.messageBodyMaxChars).toBe(20_000);
    expect(runtime.publicBaseUrl).toBeNull();
    expect(runtime.sources.aiModel).toBe('default');
  });

  it('allows zero as an unlimited daily AI cap from the database or env', () => {
    const fromDb = resolveRuntime(
      { ...emptyRow, ai_daily_cap: 0 },
      { ...configEnv(config), AI_DAILY_CAP: '50' },
      { googleClientSecret: null, aiApiKey: null, discordBotToken: null },
    );
    expect(fromDb.ai.dailyCap).toBe(0);
    expect(fromDb.sources.aiDailyCap).toBe('database');

    const fromEnv = resolveRuntime(emptyRow, { AI_DAILY_CAP: '0' }, {
      googleClientSecret: null,
      aiApiKey: null,
      discordBotToken: null,
    });
    expect(fromEnv.ai.dailyCap).toBe(0);
    expect(fromEnv.sources.aiDailyCap).toBe('environment');
  });

  it('applies a patch without touching unrelated fields', async () => {
    const { db, runtime } = createMemoryDbWithRuntime({
      ...emptyRow,
      ai_model: 'keep-me',
      discord_channel_id: '123456789012345678',
    });
    const next = await applyConfigPatch(
      {
        db,
        runtime,
        gmail: createGmail(),
        cipher,
        logger: createLogger('silent', 'test'),
        ownerId: 'owner-1',
      },
      { aiModel: 'patched' },
    );

    expect(next.config.sections.ai.model.value).toBe('patched');
    expect(next.config.sections.discord.channelId.value).toBe(
      '123456789012345678',
    );
  });

  it('saves a zero daily AI cap through the dashboard patch', async () => {
    const { db, runtime } = createMemoryDbWithRuntime({ ...emptyRow });
    const next = await applyConfigPatch(
      {
        db,
        runtime,
        gmail: createGmail(),
        cipher,
        logger: createLogger('silent', 'test'),
        ownerId: 'owner-1',
      },
      { aiDailyCap: 0 },
    );

    expect(next.config.sections.ai.dailyCap.value).toBe(0);
    expect(next.config.sections.ai.dailyCap.source).toBe('database');
  });
});

describe('runtime config secrets', () => {
  it('stores secrets encrypted and returns only last4', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      google_client_secret: cipher.encrypt('google-secret-1234'),
      ai_api_key: cipher.encrypt('ai-secret-5678'),
      discord_bot_token: cipher.encrypt('bot-token-9012'),
    };
    const { app } = createAppWithRuntime(row);

    const cookie = await login(app);
    const response = await request(app)
      .get('/dashboard/api/config')
      .set('Cookie', cookie)
      .expect(200);

    const json = JSON.stringify(response.body);
    expect(json).not.toContain('google-secret-1234');
    expect(json).not.toContain('ai-secret-5678');
    expect(json).not.toContain('bot-token-9012');
    expect(response.body.config.sections.ai.apiKey).toMatchObject({
      configured: true,
      last4: '5678',
    });
    expect(response.body.config.sections.google.clientSecret).toMatchObject({
      configured: true,
      last4: '1234',
    });
    expect(response.body.config.sections.discord.botToken).toMatchObject({
      configured: true,
      last4: '9012',
    });
  });

  it('keeps the existing secret when a patch omits it', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_api_key: cipher.encrypt('keep-me-0000'),
    };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiModel: 'other-model' })
      .expect(200);

    expect(state.row.ai_api_key).not.toBe('keep-me-0000');
    expect(state.row.ai_api_key).toContain('v1.');
    const response = await request(app)
      .get('/dashboard/api/config')
      .set('Cookie', cookie)
      .expect(200);
    expect(response.body.config.sections.ai.apiKey.last4).toBe('0000');
  });

  it('clears a secret only on an explicit clear', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_api_key: cipher.encrypt('remove-me-0000'),
    };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ clearAiApiKey: true })
      .expect(200);

    expect(state.row.ai_api_key).toBe('');
    const response = await request(app)
      .get('/dashboard/api/config')
      .set('Cookie', cookie)
      .expect(200);
    expect(response.body.config.sections.ai.apiKey.configured).toBe(false);
    expect(response.body.config.sections.ai.apiKey.last4).toBeNull();
  });

  it('rejects invalid values before writing', async () => {
    const row: RuntimeRow = { ...emptyRow, ai_model: 'keep-me' };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);

    const response = await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiBaseUrl: 'ftp://example.com' })
      .expect(400);

    expect(response.body.error).toBe('invalid_request');
    expect(response.body.issues[0].path).toBe('aiBaseUrl');
    expect(state.row.ai_model).toBe('keep-me');
  });

  it('keeps the path prefix on the AI base URL', async () => {
    const { app, state } = createAppWithRuntime({ ...emptyRow });
    const cookie = await login(app);

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({
        aiBaseUrl: 'https://93.184.216.34/v1/',
        aiApiKey: 'new-key',
      })
      .expect(200);

    expect(state.row.ai_base_url).toBe('https://93.184.216.34/v1');
    const response = await request(app)
      .get('/dashboard/api/config')
      .set('Cookie', cookie)
      .expect(200);
    expect(response.body.config.sections.ai.baseUrl).toMatchObject({
      value: 'https://93.184.216.34/v1',
      source: 'database',
    });
  });

  it('still reduces the public base URL to its origin', async () => {
    const { app, state } = createAppWithRuntime({ ...emptyRow });
    const cookie = await login(app);

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ publicBaseUrl: 'https://bridge.example/app/' })
      .expect(200);

    expect(state.row.public_base_url).toBe('https://bridge.example');
  });

  it('requires a session for the config routes', async () => {
    const { app } = createAppWithRuntime({ ...emptyRow });
    await request(app).get('/dashboard/api/config').expect(401);
    await request(app)
      .put('/dashboard/api/config')
      .send({ aiModel: 'x' })
      .expect(401);
  });

  it('requires the AI key to be re-entered when the base URL changes', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_base_url: 'https://93.184.216.34/v1',
      ai_api_key: cipher.encrypt('stored-key'),
    };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);

    const rejected = await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiBaseUrl: 'https://1.1.1.1/v1' })
      .expect(400);

    expect(rejected.body.error).toBe('invalid_request');
    expect(rejected.body.issues[0].path).toBe('aiApiKey');
    expect(state.row.ai_base_url).toBe('https://93.184.216.34/v1');

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiBaseUrl: 'https://1.1.1.1/v1', aiApiKey: 'new-key' })
      .expect(200);
    expect(state.row.ai_base_url).toBe('https://1.1.1.1/v1');
  });

  it('allows saving the same normalized base URL without re-entering the key', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_base_url: 'https://93.184.216.34/v1',
      ai_api_key: cipher.encrypt('stored-key'),
    };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);

    await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiBaseUrl: 'https://93.184.216.34/v1/' })
      .expect(200);
    expect(state.row.ai_base_url).toBe('https://93.184.216.34/v1');
  });

  it('rejects AI test overrides that change the base URL without a key', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const row: RuntimeRow = {
        ...emptyRow,
        ai_base_url: 'https://93.184.216.34/v1',
        ai_api_key: cipher.encrypt('stored-key'),
      };
      const { app } = createAppWithRuntime(row);
      const cookie = await login(app);

      const response = await request(app)
        .post('/dashboard/api/config/test')
        .set('Cookie', cookie)
        .send({
          section: 'ai',
          overrides: { aiBaseUrl: 'https://1.1.1.1/v1' },
        })
        .expect(400);

      expect(response.body.issues[0].path).toBe('overrides.aiApiKey');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects SSRF targets as AI base URLs', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_base_url: 'https://93.184.216.34/v1',
      ai_api_key: cipher.encrypt('stored-key'),
    };
    const { app, state } = createAppWithRuntime(row);
    const cookie = await login(app);
    const blocked = [
      'http://127.0.0.1/v1',
      'http://localhost:8080/v1',
      'http://10.0.0.5/v1',
      'http://192.168.1.20/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/v1',
      'http://[::ffff:127.0.0.1]/v1',
      'http://redis:6379',
      'http://metadata.google.internal/computeMetadata/v1',
    ];

    for (const aiBaseUrl of blocked) {
      const response = await request(app)
        .put('/dashboard/api/config')
        .set('Cookie', cookie)
        .send({ aiBaseUrl, aiApiKey: 'attacker-key' })
        .expect(400);
      expect(response.body.issues[0].path).toBe('aiBaseUrl');
    }
    expect(state.row.ai_base_url).toBe('https://93.184.216.34/v1');

    const testResponse = await request(app)
      .post('/dashboard/api/config/test')
      .set('Cookie', cookie)
      .send({
        section: 'ai',
        overrides: { aiBaseUrl: 'http://127.0.0.1/v1', aiApiKey: 'attacker-key' },
      })
      .expect(400);
    expect(testResponse.body.issues[0].path).toBe('overrides.aiBaseUrl');
  });

  it('rejects AI base URLs whose DNS resolution points at a private address', async () => {
    const lookupHost = vi.fn(async () => [
      { address: '10.0.0.7', family: 4 },
    ]);
    const row: RuntimeRow = {
      ...emptyRow,
      ai_base_url: 'https://93.184.216.34/v1',
      ai_api_key: cipher.encrypt('stored-key'),
    };
    const { app } = createAppWithRuntime(row, config, lookupHost);
    const cookie = await login(app);

    const response = await request(app)
      .put('/dashboard/api/config')
      .set('Cookie', cookie)
      .send({ aiBaseUrl: 'https://rebind.example/v1', aiApiKey: 'new-key' })
      .expect(400);
    expect(response.body.issues[0].path).toBe('aiBaseUrl');

    const testResponse = await request(app)
      .post('/dashboard/api/config/test')
      .set('Cookie', cookie)
      .send({
        section: 'ai',
        overrides: {
          aiBaseUrl: 'https://rebind.example/v1',
          aiApiKey: 'new-key',
        },
      })
      .expect(400);
    expect(testResponse.body.issues[0].path).toBe('overrides.aiBaseUrl');
  });

  it('does not return raw upstream response bodies from the AI test', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":"sensitive upstream body"}', { status: 400 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const row: RuntimeRow = {
        ...emptyRow,
        ai_base_url: 'https://93.184.216.34/v1',
        ai_api_key: cipher.encrypt('stored-key'),
      };
      const { app } = createAppWithRuntime(row);
      const cookie = await login(app);

      const response = await request(app)
        .post('/dashboard/api/config/test')
        .set('Cookie', cookie)
        .send({ section: 'ai' })
        .expect(200);

      expect(response.body.ok).toBe(false);
      expect(response.body.error).toBe('AI provider responded with 400');
      expect(JSON.stringify(response.body)).not.toContain('sensitive upstream body');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('runtime config propagation', () => {
  it('uses a saved base URL, key and model without a restart', async () => {
    const row: RuntimeRow = {
      ...emptyRow,
      ai_base_url: 'https://old-ai.example/v1',
      ai_api_key: cipher.encrypt('old-key'),
      ai_model: 'old-model',
    };
    const { db, runtime } = createMemoryDbWithRuntime(row);
    const gmail = createGmail();
    const applied = await applyConfigPatch(
      {
        db,
        runtime,
        gmail,
        cipher,
        logger: createLogger('silent', 'test'),
        ownerId: 'owner-1',
      },
      {
        aiBaseUrl: 'https://new-ai.example/v1',
        aiApiKey: 'new-key',
        aiModel: 'new-model',
      },
    );
    expect(applied.config.sections.ai.model.value).toBe('new-model');

    const captured: { url?: string; auth?: string; model?: string } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | Request, init?: RequestInit) => {
        captured.url = String(input);
        captured.auth = new Headers(init?.headers).get('authorization') ?? undefined;
        captured.model = JSON.parse(String(init?.body)).model;
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  notify: true,
                  message: 'Posted',
                  reason: 'Test',
                }),
              },
            },
          ],
        });
      }),
    );

    const ai = createAiClient(runtime);
    await ai.analyze(
      {
        mailbox: 'user@example.com',
        sender: 'Alice <alice@example.com>',
        subject: 'Hello',
        receivedAt: new Date(),
        body: 'Body',
      },
      { systemPrompt: 'System', userPromptTemplate: '{body}', temperature: 0, enabled: true, version: 1 },
    );

    expect(captured.url).toBe('https://new-ai.example/v1/chat/completions');
    expect(captured.model).toBe('new-model');
    expect(captured.auth).toBe('Bearer new-key');
    expect(captured.auth).not.toContain('old-key');
    vi.unstubAllGlobals();
  });

  it('re-registers watches when the Pub/Sub topic changes', async () => {
    const { db, runtime } = createMemoryDbWithRuntime({
      ...emptyRow,
      pubsub_topic: 'projects/old/topics/one',
    });
    const gmail = createGmail();
    const applied = await applyConfigPatch(
      {
        db,
        runtime,
        gmail,
        cipher,
        logger: createLogger('silent', 'test'),
        ownerId: 'owner-1',
      },
      { pubsubTopic: 'projects/new/topics/two' },
    );

    expect(gmail.watch).toHaveBeenCalledWith(
      'refresh-token',
      'projects/new/topics/two',
    );
    expect(applied.followUps.watches).toHaveLength(1);
    expect(applied.followUps.watches[0].ok).toBe(true);
  });

  it('marks mailboxes for reconnect when the Google client changes', async () => {
    const { db, runtime } = createMemoryDbWithRuntime({
      ...emptyRow,
      google_client_id: 'old-client',
      google_client_secret: cipher.encrypt('old-secret'),
    });
    const gmail = createGmail();
    const applied = await applyConfigPatch(
      {
        db,
        runtime,
        gmail,
        cipher,
        logger: createLogger('silent', 'test'),
        ownerId: 'owner-1',
      },
      { googleClientId: 'new-client' },
    );

    expect(applied.followUps.reconnectRequired).toBe(1);
    expect(applied.followUps.warnings).toContain(
      'Stored refresh tokens belong to the previous Google OAuth client. Reconnect each mailbox.',
    );
  });
});

describe('unconfigured runtime', () => {
  it('rejects the webhook with 503 when Pub/Sub verification has no config', async () => {
    const { app } = createAppWithRuntime(
      {
        ...emptyRow,
        pubsub_topic: null,
        pubsub_audience: null,
        pubsub_service_account: null,
      },
      testConfig({ PUBSUB_VERIFY: 'true' }),
    );
    const response = await request(app).post('/webhook/gmail').send({}).expect(503);
    expect(response.body.error).toBe('not_configured');
    expect(response.body.section).toBe('pubsub');
  });

  it('refuses OAuth connect when Google is not configured', async () => {
    const { app } = createAppWithRuntime(
      { ...emptyRow },
      testConfig({
        GOOGLE_CLIENT_ID: undefined as unknown as string,
        GOOGLE_CLIENT_SECRET: undefined as unknown as string,
        GOOGLE_REDIRECT_URI: undefined as unknown as string,
      }),
    );
    const cookie = await login(app);
    const response = await request(app)
      .get('/auth/google')
      .set('Cookie', cookie)
      .expect(503);
    expect(response.body.error).toBe('not_configured');
    expect(response.body.section).toBe('google');
  });

  it('reports not configured for the AI test endpoint', async () => {
    const { app } = createAppWithRuntime(
      { ...emptyRow },
      testConfig({ AI_API_KEY: undefined as unknown as string }),
    );
    const cookie = await login(app);
    const response = await request(app)
      .post('/ai/test')
      .set('Cookie', cookie)
      .send({ body: 'Hello' })
      .expect(503);
    expect(response.body.error).toBe('not_configured');
    expect(response.body.section).toBe('ai');
  });
});