import { loadConfig, type Config } from '../src/config';

export const baseEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://test',
  REDIS_URL: 'redis://test',
  API_KEY: 'test-api-key-1234567890',
  TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  DEFAULT_OWNER_ID: 'owner-1',
  DASHBOARD_PASSWORD: 'test-dashboard-password',
  DASHBOARD_SESSION_SECRET: 'test-session-secret-0123456789',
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
