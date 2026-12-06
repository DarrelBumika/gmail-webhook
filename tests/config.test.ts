import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://test',
  REDIS_URL: 'redis://test',
  API_KEY: 'test-api-key-1234567890',
  TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  PUBSUB_TOPIC: 'projects/test/topics/gmail',
  PUBSUB_VERIFY: 'false',
} as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('accepts a dev config with verification disabled', () => {
    const config = loadConfig(base);
    expect(config.PUBSUB_VERIFY).toBe(false);
    expect(config.PROCESS_ROLE).toBe('all');
  });

  it('requires the audience and service account when verification is on', () => {
    expect(() =>
      loadConfig({ ...base, PUBSUB_VERIFY: 'true' }),
    ).toThrow(/PUBSUB_AUDIENCE/);
  });

  it('refuses to disable verification in production', () => {
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        GOOGLE_REDIRECT_URI: 'https://example.com/auth/google/callback',
      }),
    ).toThrow(/PUBSUB_VERIFY/);
  });

  it('requires an HTTPS OAuth redirect URI in production', () => {
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        PUBSUB_VERIFY: 'true',
        PUBSUB_AUDIENCE: 'https://example.com/webhook/gmail',
        PUBSUB_SERVICE_ACCOUNT: 'push@example.iam.gserviceaccount.com',
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI/);
  });

  it('leaves Discord off by default and requires token and channel together', () => {
    expect(loadConfig(base).DISCORD_BOT_TOKEN).toBeUndefined();
    expect(() =>
      loadConfig({ ...base, DISCORD_BOT_TOKEN: 'token' }),
    ).toThrow(/DISCORD_CHANNEL_ID/);
    const config = loadConfig({
      ...base,
      DISCORD_BOT_TOKEN: 'token',
      DISCORD_CHANNEL_ID: '123456789012345678',
    });
    expect(config.DISCORD_INCLUDE_SNIPPET).toBe(true);
  });
});
