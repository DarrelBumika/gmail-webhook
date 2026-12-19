import { loadConfig, type Config } from '../src/config';
import {
  MAX_ATTEMPTS,
  type ThrottleStore,
} from '../src/security/throttle';
import {
  applyRuntimeOverrides,
  resolveRuntime,
  staticRuntimeProvider,
  type ConfigPatch,
  type RuntimeConfigProvider,
  type RuntimeRow,
} from '../src/runtime-config';

export const baseEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://test',
  REDIS_URL: 'redis://test',
  API_KEY: 'test-api-key-1234567890-abcdefghijkl',
  TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  DEFAULT_OWNER_ID: 'owner-1',
  DASHBOARD_PASSWORD: 'test-dashboard-password',
  DASHBOARD_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  PUBSUB_TOPIC: 'projects/test/topics/gmail',
  PUBSUB_VERIFY: 'false',
  AI_BASE_URL: 'https://api.openai.com/v1',
  AI_API_KEY: 'test-ai-key',
  AI_MODEL: 'test-model',
  DISCORD_BOT_TOKEN: 'test-discord-token',
  DISCORD_CHANNEL_ID: '123456789012345678',
};

export function testConfig(overrides: NodeJS.ProcessEnv = {}): Config {
  return loadConfig({ ...baseEnv, ...overrides });
}

export function jsonResponse(
  body: unknown,
  init: ResponseInit = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

const emptyRuntimeRow: RuntimeRow = {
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

export function configEnv(config: Config): NodeJS.ProcessEnv {
  return {
    GOOGLE_CLIENT_ID: config.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: config.GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: config.GOOGLE_REDIRECT_URI,
    PUBSUB_TOPIC: config.PUBSUB_TOPIC,
    PUBSUB_VERIFY: config.PUBSUB_VERIFY ? 'true' : 'false',
    PUBSUB_AUDIENCE: config.PUBSUB_AUDIENCE,
    PUBSUB_SERVICE_ACCOUNT: config.PUBSUB_SERVICE_ACCOUNT,
    AI_BASE_URL: config.AI_BASE_URL,
    AI_API_KEY: config.AI_API_KEY,
    AI_MODEL: config.AI_MODEL,
    AI_TIMEOUT_MS: String(config.AI_TIMEOUT_MS),
    AI_DAILY_CAP: String(config.AI_DAILY_CAP),
    DISCORD_BOT_TOKEN: config.DISCORD_BOT_TOKEN,
    DISCORD_CHANNEL_ID: config.DISCORD_CHANNEL_ID,
    DISCORD_TIMEOUT_MS: String(config.DISCORD_TIMEOUT_MS),
    DISCORD_MAX_CHUNKS: String(config.DISCORD_MAX_CHUNKS),
    DASHBOARD_URL: config.DASHBOARD_URL,
    PUBLIC_BASE_URL: config.PUBLIC_BASE_URL,
    MESSAGE_BODY_MAX_CHARS: String(config.MESSAGE_BODY_MAX_CHARS),
  };
}

export function createMemoryThrottle(): ThrottleStore {
  const counts = new Map<string, number>();
  return {
    async isThrottled(key) {
      return (counts.get(key) ?? 0) >= MAX_ATTEMPTS;
    },
    async recordFailure(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    async clearFailures(key) {
      counts.delete(key);
    },
  };
}

export function testRuntime(
  config: Config,
  patch?: ConfigPatch,
): RuntimeConfigProvider {
  const runtime = resolveRuntime(emptyRuntimeRow, configEnv(config), {
    googleClientSecret: config.GOOGLE_CLIENT_SECRET ?? null,
    aiApiKey: config.AI_API_KEY ?? null,
    discordBotToken: config.DISCORD_BOT_TOKEN ?? null,
  });
  return staticRuntimeProvider(
    patch ? applyRuntimeOverrides(runtime, patch) : runtime,
  );
}