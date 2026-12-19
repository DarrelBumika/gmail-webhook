import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { baseEnv } from './support';

describe('loadConfig', () => {
  it('accepts a dev config with verification disabled', () => {
    const config = loadConfig(baseEnv);
    expect(config.PUBSUB_VERIFY).toBe(false);
    expect(config.PROCESS_ROLE).toBe('all');
    expect(config.AI_BASE_URL).toBe('https://api.openai.com/v1');
    expect(config.DISCORD_MAX_CHUNKS).toBe(3);
    expect(config.AI_DAILY_CAP).toBe(200);
    expect(config.DASHBOARD_URL).toBeUndefined();
  });

  it('loads with verification on but no Pub/Sub values, deferring to the 503 path', () => {
    const config = loadConfig({ ...baseEnv, PUBSUB_VERIFY: 'true' });
    expect(config.PUBSUB_VERIFY).toBe(true);
    expect(config.PUBSUB_AUDIENCE).toBeUndefined();
    expect(config.PUBSUB_SERVICE_ACCOUNT).toBeUndefined();
  });

  it('refuses to disable verification in production', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        GOOGLE_REDIRECT_URI: 'https://example.com/auth/google/callback',
      }),
    ).toThrow(/PUBSUB_VERIFY/);
  });

  it('does not require OAuth or Pub/Sub values in production', () => {
    // Runtime values can come from Postgres; loadConfig must not require them or
    // the process exits before the dashboard can report what is missing.
    const config = loadConfig({
      ...baseEnv,
      NODE_ENV: 'production',
      PUBSUB_VERIFY: 'true',
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      GOOGLE_REDIRECT_URI: undefined,
      PUBSUB_TOPIC: undefined,
      PUBSUB_AUDIENCE: undefined,
      PUBSUB_SERVICE_ACCOUNT: undefined,
    });
    expect(config.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(config.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(config.GOOGLE_REDIRECT_URI).toBeUndefined();
    expect(config.PUBSUB_TOPIC).toBeUndefined();
    expect(config.PUBSUB_AUDIENCE).toBeUndefined();
    expect(config.PUBSUB_SERVICE_ACCOUNT).toBeUndefined();
  });

  it('requires an HTTPS OAuth redirect URI in production', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        PUBSUB_VERIFY: 'true',
        PUBSUB_AUDIENCE: 'https://example.com/webhook/gmail',
        PUBSUB_SERVICE_ACCOUNT: 'push@example.iam.gserviceaccount.com',
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI/);
  });

  it('requires an AI model, AI key, Discord token and Discord channel', () => {
    expect(() => loadConfig({ ...baseEnv, AI_MODEL: '' })).toThrow(/AI_MODEL/);
    expect(() => loadConfig({ ...baseEnv, AI_API_KEY: '' })).toThrow(/AI_API_KEY/);
    expect(() =>
      loadConfig({ ...baseEnv, DISCORD_BOT_TOKEN: '' }),
    ).toThrow(/DISCORD_BOT_TOKEN/);
    expect(() =>
      loadConfig({ ...baseEnv, DISCORD_CHANNEL_ID: 'not-a-snowflake' }),
    ).toThrow(/DISCORD_CHANNEL_ID/);
  });

  it('bounds the Discord chunk count', () => {
    expect(() =>
      loadConfig({ ...baseEnv, DISCORD_MAX_CHUNKS: '0' }),
    ).toThrow(/DISCORD_MAX_CHUNKS/);
  });

  it('requires a session secret whenever the password is set', () => {
    expect(() =>
      loadConfig({ ...baseEnv, DASHBOARD_SESSION_SECRET: '' }),
    ).toThrow(/DASHBOARD_SESSION_SECRET/);
    expect(() =>
      loadConfig({ ...baseEnv, DASHBOARD_SESSION_SECRET: 'short' }),
    ).toThrow(/DASHBOARD_SESSION_SECRET/);
    expect(() =>
      loadConfig({ ...baseEnv, DASHBOARD_PASSWORD: 'short' }),
    ).toThrow(/DASHBOARD_PASSWORD/);
  });

  it('enforces stronger minimum lengths for auth secrets', () => {
    expect(() => loadConfig({ ...baseEnv, API_KEY: 'a'.repeat(31) })).toThrow(
      /API_KEY/,
    );
    expect(
      loadConfig({ ...baseEnv, API_KEY: 'a'.repeat(32) }).API_KEY,
    ).toHaveLength(32);
    expect(() =>
      loadConfig({ ...baseEnv, DASHBOARD_PASSWORD: 'a'.repeat(15) }),
    ).toThrow(/DASHBOARD_PASSWORD/);
    expect(
      loadConfig({ ...baseEnv, DASHBOARD_PASSWORD: 'a'.repeat(16) })
        .DASHBOARD_PASSWORD,
    ).toHaveLength(16);
    expect(() =>
      loadConfig({ ...baseEnv, DASHBOARD_SESSION_SECRET: 'a'.repeat(31) }),
    ).toThrow(/DASHBOARD_SESSION_SECRET/);
    expect(
      loadConfig({ ...baseEnv, DASHBOARD_SESSION_SECRET: 'a'.repeat(32) })
        .DASHBOARD_SESSION_SECRET,
    ).toHaveLength(32);
  });

  it('leaves the dashboard login disabled when the credentials are unset', () => {
    const config = loadConfig({
      ...baseEnv,
      DASHBOARD_PASSWORD: '',
      DASHBOARD_SESSION_SECRET: '',
    });
    expect(config.DASHBOARD_PASSWORD).toBeUndefined();
    expect(config.DASHBOARD_SESSION_SECRET).toBeUndefined();
  });

  it('defaults message retention to 30 days with a daily purge schedule', () => {
    const config = loadConfig(baseEnv);
    expect(config.MESSAGE_RETENTION_DAYS).toBe(30);
    expect(config.RETENTION_PURGE_CRON).toBe('30 3 * * *');
    expect(
      loadConfig({ ...baseEnv, MESSAGE_RETENTION_DAYS: '0' })
        .MESSAGE_RETENTION_DAYS,
    ).toBe(0);
    expect(() =>
      loadConfig({ ...baseEnv, MESSAGE_RETENTION_DAYS: '-1' }),
    ).toThrow(/MESSAGE_RETENTION_DAYS/);
  });

  it('accepts a dashboard URL and treats an empty value as unset', () => {
    const config = loadConfig({
      ...baseEnv,
      DASHBOARD_URL: 'http://localhost:3001/dashboard',
    });
    expect(config.DASHBOARD_URL).toBe('http://localhost:3001/dashboard');
    expect(loadConfig({ ...baseEnv, DASHBOARD_URL: '' }).DASHBOARD_URL).toBe(
      undefined,
    );
  });

  it('accepts PUBLIC_BASE_URL and treats an empty value as unset', () => {
    expect(
      loadConfig({ ...baseEnv, PUBLIC_BASE_URL: 'https://bridge.example' })
        .PUBLIC_BASE_URL,
    ).toBe('https://bridge.example');
    expect(
      loadConfig({ ...baseEnv, PUBLIC_BASE_URL: '' }).PUBLIC_BASE_URL,
    ).toBeUndefined();
    expect(() =>
      loadConfig({ ...baseEnv, PUBLIC_BASE_URL: 'not-a-url' }),
    ).toThrow(/PUBLIC_BASE_URL/);
  });
});
