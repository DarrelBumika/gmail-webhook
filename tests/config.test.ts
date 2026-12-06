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

  it('defaults the Hermes bridge to the local agent webhook', () => {
    const config = loadConfig(base);
    expect(config.HERMES_WEBHOOK_URL).toBe(
      'http://127.0.0.1:8644/webhooks/gmail-new-email',
    );
    expect(config.HERMES_WEBHOOK_SECRET).toBeUndefined();
  });

  it('accepts a Hermes webhook secret and timeout', () => {
    const config = loadConfig({
      ...base,
      HERMES_WEBHOOK_SECRET: 'a-very-long-hermes-secret',
      HERMES_DELIVERY_TIMEOUT_MS: '2500',
    });
    expect(config.HERMES_WEBHOOK_SECRET).toBe('a-very-long-hermes-secret');
    expect(config.HERMES_DELIVERY_TIMEOUT_MS).toBe(2500);
  });

  it('treats an empty Hermes secret as unset', () => {
    expect(
      loadConfig({ ...base, HERMES_WEBHOOK_SECRET: '' }).HERMES_WEBHOOK_SECRET,
    ).toBeUndefined();
  });

  it('requires HTTPS for a non-loopback Hermes URL', () => {
    expect(() =>
      loadConfig({ ...base, HERMES_WEBHOOK_URL: 'http://hermes.example.com/hook' }),
    ).toThrow(/HTTPS/);
    expect(() =>
      loadConfig({ ...base, HERMES_WEBHOOK_URL: 'https://hermes.example.com/hook' }),
    ).not.toThrow();
  });
});
