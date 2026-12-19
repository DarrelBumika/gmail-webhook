import type { Db } from './db';
import type { TokenCipher } from './crypto';
import type { Logger } from './logger';

export type ConfigSource = 'database' | 'environment' | 'default' | 'derived';

export interface RuntimeRow {
  google_client_id: string | null;
  google_client_secret: string | null;
  pubsub_topic: string | null;
  pubsub_audience: string | null;
  pubsub_service_account: string | null;
  ai_base_url: string | null;
  ai_api_key: string | null;
  ai_model: string | null;
  ai_timeout_ms: number | null;
  ai_daily_cap: number | null;
  discord_bot_token: string | null;
  discord_channel_id: string | null;
  discord_timeout_ms: number | null;
  discord_max_chunks: number | null;
  public_base_url: string | null;
  message_body_max_chars: number | null;
  updated_at: Date;
}

export interface DecryptedSecrets {
  googleClientSecret: string | null;
  aiApiKey: string | null;
  discordBotToken: string | null;
}

export interface RuntimeConfig {
  google: {
    clientId: string | null;
    clientSecret: string | null;
    redirectUri: string | null;
    configured: boolean;
  };
  pubsub: {
    topic: string | null;
    audience: string | null;
    serviceAccount: string | null;
    verify: boolean;
    pushEndpoint: string | null;
    configured: boolean;
  };
  ai: {
    baseUrl: string | null;
    apiKey: string | null;
    model: string | null;
    timeoutMs: number;
    dailyCap: number;
    configured: boolean;
  };
  discord: {
    botToken: string | null;
    channelId: string | null;
    timeoutMs: number;
    maxChunks: number;
    configured: boolean;
  };
  publicBaseUrl: string | null;
  dashboardUrl: string | null;
  messageBodyMaxChars: number;
  sources: RuntimeSources;
  warnings: string[];
}

export interface RuntimeSources {
  googleClientId: ConfigSource;
  googleClientSecret: ConfigSource;
  pubsubTopic: ConfigSource;
  pubsubAudience: ConfigSource;
  pubsubServiceAccount: ConfigSource;
  aiBaseUrl: ConfigSource;
  aiApiKey: ConfigSource;
  aiModel: ConfigSource;
  discordBotToken: ConfigSource;
  discordChannelId: ConfigSource;
  publicBaseUrl: ConfigSource;
  dashboardUrl: ConfigSource;
  messageBodyMaxChars: ConfigSource;
  aiTimeoutMs: ConfigSource;
  aiDailyCap: ConfigSource;
  discordTimeoutMs: ConfigSource;
  discordMaxChunks: ConfigSource;
}

export interface ConfigPatch {
  googleClientId?: string;
  googleClientSecret?: string;
  clearGoogleClientSecret?: boolean;
  pubsubTopic?: string | null;
  pubsubAudience?: string | null;
  pubsubServiceAccount?: string | null;
  aiBaseUrl?: string;
  aiApiKey?: string;
  clearAiApiKey?: boolean;
  aiModel?: string | null;
  aiTimeoutMs?: number;
  aiDailyCap?: number;
  discordBotToken?: string;
  clearDiscordBotToken?: boolean;
  discordChannelId?: string | null;
  discordTimeoutMs?: number;
  discordMaxChunks?: number;
  publicBaseUrl?: string | null;
  messageBodyMaxChars?: number;
}

export interface RuntimeConfigProvider {
  get(): Promise<RuntimeConfig>;
  refresh(): Promise<RuntimeConfig>;
  invalidate(): void;
}

const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_AI_TIMEOUT_MS = 30_000;
const DEFAULT_AI_DAILY_CAP = 200;
const DEFAULT_DISCORD_TIMEOUT_MS = 10_000;
const DEFAULT_DISCORD_MAX_CHUNKS = 3;
const DEFAULT_BODY_MAX_CHARS = 20_000;

function text(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function origin(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

function number(
  dbValue: number | null | undefined,
  envValue: string | null,
  fallback: number,
): { value: number; source: ConfigSource } {
  if (typeof dbValue === 'number' && Number.isFinite(dbValue) && dbValue > 0) {
    return { value: Math.trunc(dbValue), source: 'database' };
  }
  const parsed = Number(envValue);
  if (envValue && Number.isFinite(parsed) && parsed > 0) {
    return { value: Math.trunc(parsed), source: 'environment' };
  }
  return { value: fallback, source: 'default' };
}

function nonNegativeNumber(
  dbValue: number | null | undefined,
  envValue: string | null,
  fallback: number,
): { value: number; source: ConfigSource } {
  if (typeof dbValue === 'number' && Number.isFinite(dbValue) && dbValue >= 0) {
    return { value: Math.trunc(dbValue), source: 'database' };
  }
  const parsed = Number(envValue);
  if (envValue && Number.isFinite(parsed) && parsed >= 0) {
    return { value: Math.trunc(parsed), source: 'environment' };
  }
  return { value: fallback, source: 'default' };
}

function pick(
  dbValue: string | null,
  envValue: string | null,
  fallback: string | null,
): { value: string | null; source: ConfigSource } {
  if (dbValue) return { value: dbValue, source: 'database' };
  if (envValue) return { value: envValue, source: 'environment' };
  return { value: fallback, source: 'default' };
}

function secretField(
  cleared: boolean,
  stored: string | null,
  fallback: string | null,
): { value: string | null; source: ConfigSource } {
  if (cleared) return { value: null, source: 'database' };
  if (stored) return { value: stored, source: 'database' };
  if (fallback) return { value: fallback, source: 'environment' };
  return { value: null, source: 'default' };
}

export function resolveRuntime(
  row: RuntimeRow | null,
  env: NodeJS.ProcessEnv,
  secrets: DecryptedSecrets,
  cleared: Partial<Record<keyof DecryptedSecrets, boolean>> = {},
): RuntimeConfig {
  const effective: DecryptedSecrets = {
    googleClientSecret: cleared.googleClientSecret ? null : secrets.googleClientSecret,
    aiApiKey: cleared.aiApiKey ? null : secrets.aiApiKey,
    discordBotToken: cleared.discordBotToken ? null : secrets.discordBotToken,
  };
  const storedPublicBase = text(row?.public_base_url);
  const publicBaseEnv = text(env.PUBLIC_BASE_URL);
  const redirectUriEnv = text(env.GOOGLE_REDIRECT_URI);
  const dashboardUrlEnv = text(env.DASHBOARD_URL);

  const explicitPublicBase = storedPublicBase ?? origin(publicBaseEnv);
  const publicBaseUrl =
    explicitPublicBase ?? origin(redirectUriEnv) ?? origin(dashboardUrlEnv);
  const pushEndpoint = publicBaseUrl
    ? `${publicBaseUrl}/webhook/gmail`
    : null;
  const redirectUri = publicBaseUrl
    ? `${publicBaseUrl}/auth/google/callback`
    : redirectUriEnv;
  const dashboardUrl = explicitPublicBase
    ? `${explicitPublicBase}/dashboard`
    : dashboardUrlEnv ?? (publicBaseUrl ? `${publicBaseUrl}/dashboard` : null);

  const storedAudience = text(row?.pubsub_audience);
  const envAudience = text(env.PUBSUB_AUDIENCE);
  const audience =
    storedAudience ?? envAudience ?? (publicBaseUrl ? pushEndpoint : null);

  const googleClientId = pick(
    text(row?.google_client_id),
    text(env.GOOGLE_CLIENT_ID),
    null,
  );
  const googleClientSecret = secretField(
    cleared.googleClientSecret ?? false,
    effective.googleClientSecret,
    env.GOOGLE_CLIENT_SECRET ?? null,
  );
  const pubsubTopic = pick(
    text(row?.pubsub_topic),
    text(env.PUBSUB_TOPIC),
    null,
  );
  const pubsubServiceAccount = pick(
    text(row?.pubsub_service_account),
    text(env.PUBSUB_SERVICE_ACCOUNT),
    null,
  );
  const aiBaseUrl = pick(
    text(row?.ai_base_url),
    text(env.AI_BASE_URL),
    DEFAULT_AI_BASE_URL,
  );
  const aiModel = pick(text(row?.ai_model), text(env.AI_MODEL), null);
  const aiApiKey = secretField(
    cleared.aiApiKey ?? false,
    effective.aiApiKey,
    env.AI_API_KEY ?? null,
  );
  const discordBotToken = secretField(
    cleared.discordBotToken ?? false,
    effective.discordBotToken,
    env.DISCORD_BOT_TOKEN ?? null,
  );
  const discordChannelId = pick(
    text(row?.discord_channel_id),
    text(env.DISCORD_CHANNEL_ID),
    null,
  );

  const aiTimeout = number(
    row?.ai_timeout_ms ?? null,
    text(env.AI_TIMEOUT_MS),
    DEFAULT_AI_TIMEOUT_MS,
  );
  const aiDailyCap = nonNegativeNumber(
    row?.ai_daily_cap ?? null,
    text(env.AI_DAILY_CAP),
    DEFAULT_AI_DAILY_CAP,
  );
  const discordTimeout = number(
    row?.discord_timeout_ms ?? null,
    text(env.DISCORD_TIMEOUT_MS),
    DEFAULT_DISCORD_TIMEOUT_MS,
  );
  const discordMaxChunks = number(
    row?.discord_max_chunks ?? null,
    text(env.DISCORD_MAX_CHUNKS),
    DEFAULT_DISCORD_MAX_CHUNKS,
  );
  const bodyMaxChars = number(
    row?.message_body_max_chars ?? null,
    text(env.MESSAGE_BODY_MAX_CHARS),
    DEFAULT_BODY_MAX_CHARS,
  );

  return {
    google: {
      clientId: googleClientId.value,
      clientSecret: googleClientSecret.value,
      redirectUri,
      configured: Boolean(
        googleClientId.value && googleClientSecret.value && redirectUri,
      ),
    },
    pubsub: {
      topic: pubsubTopic.value,
      audience,
      serviceAccount: pubsubServiceAccount.value,
      verify: env.PUBSUB_VERIFY !== 'false',
      pushEndpoint,
      configured: Boolean(
        pubsubTopic.value &&
          (env.PUBSUB_VERIFY === 'false' ||
            (audience && pubsubServiceAccount.value)),
      ),
    },
    ai: {
      baseUrl: aiBaseUrl.value,
      apiKey: aiApiKey.value,
      model: aiModel.value,
      timeoutMs: aiTimeout.value,
      dailyCap: aiDailyCap.value,
      configured: Boolean(aiBaseUrl.value && aiApiKey.value && aiModel.value),
    },
    discord: {
      botToken: discordBotToken.value,
      channelId: discordChannelId.value,
      timeoutMs: discordTimeout.value,
      maxChunks: discordMaxChunks.value,
      configured: Boolean(discordBotToken.value && discordChannelId.value),
    },
    publicBaseUrl,
    dashboardUrl,
    messageBodyMaxChars: bodyMaxChars.value,
    sources: {
      googleClientId: googleClientId.source,
      googleClientSecret: googleClientSecret.source,
      pubsubTopic: pubsubTopic.source,
      pubsubAudience: storedAudience
        ? 'database'
        : envAudience
          ? 'environment'
          : publicBaseUrl
            ? 'derived'
            : 'default',
      pubsubServiceAccount: pubsubServiceAccount.source,
      aiBaseUrl: aiBaseUrl.source,
      aiApiKey: aiApiKey.source,
      aiModel: aiModel.source,
      discordBotToken: discordBotToken.source,
      discordChannelId: discordChannelId.source,
      publicBaseUrl: storedPublicBase
        ? 'database'
        : publicBaseEnv || redirectUriEnv || dashboardUrlEnv
          ? 'environment'
          : 'default',
      dashboardUrl: storedPublicBase || publicBaseEnv
        ? 'derived'
        : dashboardUrlEnv
          ? 'environment'
          : publicBaseUrl
            ? 'derived'
            : 'default',
      messageBodyMaxChars: bodyMaxChars.source,
      aiTimeoutMs: aiTimeout.source,
      aiDailyCap: aiDailyCap.source,
      discordTimeoutMs: discordTimeout.source,
      discordMaxChunks: discordMaxChunks.source,
    },
    warnings: [],
  };
}

export function applyRuntimeOverrides(
  base: RuntimeConfig,
  patch: ConfigPatch,
): RuntimeConfig {
  const googleClientId =
    patch.googleClientId !== undefined
      ? patch.googleClientId
      : base.google.clientId;
  const googleClientSecret = patch.clearGoogleClientSecret
    ? null
    : patch.googleClientSecret !== undefined
      ? patch.googleClientSecret
      : base.google.clientSecret;
  const pubsubTopic =
    patch.pubsubTopic !== undefined ? patch.pubsubTopic : base.pubsub.topic;
  const pubsubAudience =
    patch.pubsubAudience !== undefined
      ? patch.pubsubAudience
      : base.pubsub.audience;
  const pubsubServiceAccount =
    patch.pubsubServiceAccount !== undefined
      ? patch.pubsubServiceAccount
      : base.pubsub.serviceAccount;
  const aiBaseUrl =
    patch.aiBaseUrl !== undefined ? patch.aiBaseUrl : base.ai.baseUrl;
  const aiApiKey = patch.clearAiApiKey
    ? null
    : patch.aiApiKey !== undefined
      ? patch.aiApiKey
      : base.ai.apiKey;
  const aiModel = patch.aiModel !== undefined ? patch.aiModel : base.ai.model;
  const aiDailyCap =
    patch.aiDailyCap !== undefined ? patch.aiDailyCap : base.ai.dailyCap;
  const discordBotToken = patch.clearDiscordBotToken
    ? null
    : patch.discordBotToken !== undefined
      ? patch.discordBotToken
      : base.discord.botToken;
  const discordChannelId =
    patch.discordChannelId !== undefined
      ? patch.discordChannelId
      : base.discord.channelId;

  const publicBaseUrl =
    patch.publicBaseUrl !== undefined ? patch.publicBaseUrl : base.publicBaseUrl;
  const pushEndpoint = publicBaseUrl
    ? `${publicBaseUrl}/webhook/gmail`
    : null;
  const redirectUri = publicBaseUrl
    ? `${publicBaseUrl}/auth/google/callback`
    : base.google.redirectUri;
  const dashboardUrl = publicBaseUrl
    ? `${publicBaseUrl}/dashboard`
    : base.dashboardUrl;
  const explicitAudience =
    base.sources.pubsubAudience === 'database' ||
    base.sources.pubsubAudience === 'environment';
  let audience: string | null;
  let audienceSource: ConfigSource;
  if (patch.pubsubAudience !== undefined) {
    audience = patch.pubsubAudience;
    audienceSource = 'database';
  } else if (explicitAudience) {
    audience = base.pubsub.audience;
    audienceSource = base.sources.pubsubAudience;
  } else if (publicBaseUrl) {
    audience = pushEndpoint;
    audienceSource = 'derived';
  } else {
    audience = null;
    audienceSource = 'default';
  }

  return {
    ...base,
    google: {
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      redirectUri,
      configured: Boolean(googleClientId && googleClientSecret && redirectUri),
    },
    pubsub: {
      topic: pubsubTopic,
      audience,
      serviceAccount: pubsubServiceAccount,
      verify: base.pubsub.verify,
      pushEndpoint,
      configured: Boolean(
        pubsubTopic &&
          (base.pubsub.verify === false ||
            (audience && pubsubServiceAccount)),
      ),
    },
    ai: {
      ...base.ai,
      baseUrl: aiBaseUrl,
      apiKey: aiApiKey,
      model: aiModel,
      dailyCap: aiDailyCap,
      configured: Boolean(aiBaseUrl && aiApiKey && aiModel),
    },
    discord: {
      ...base.discord,
      botToken: discordBotToken,
      channelId: discordChannelId,
      configured: Boolean(discordBotToken && discordChannelId),
    },
    publicBaseUrl,
    dashboardUrl,
    messageBodyMaxChars: base.messageBodyMaxChars,
    sources: {
      ...base.sources,
      googleClientId:
        patch.googleClientId !== undefined
          ? 'database'
          : base.sources.googleClientId,
      googleClientSecret:
        patch.clearGoogleClientSecret || patch.googleClientSecret !== undefined
          ? 'database'
          : base.sources.googleClientSecret,
      pubsubTopic:
        patch.pubsubTopic !== undefined ? 'database' : base.sources.pubsubTopic,
      pubsubAudience: audienceSource,
      pubsubServiceAccount:
        patch.pubsubServiceAccount !== undefined
          ? 'database'
          : base.sources.pubsubServiceAccount,
      aiBaseUrl:
        patch.aiBaseUrl !== undefined ? 'database' : base.sources.aiBaseUrl,
      aiApiKey:
        patch.clearAiApiKey || patch.aiApiKey !== undefined
          ? 'database'
          : base.sources.aiApiKey,
      aiModel: patch.aiModel !== undefined ? 'database' : base.sources.aiModel,
      aiDailyCap:
        patch.aiDailyCap !== undefined
          ? 'database'
          : base.sources.aiDailyCap,
      discordBotToken:
        patch.clearDiscordBotToken || patch.discordBotToken !== undefined
          ? 'database'
          : base.sources.discordBotToken,
      discordChannelId:
        patch.discordChannelId !== undefined
          ? 'database'
          : base.sources.discordChannelId,
      publicBaseUrl:
        patch.publicBaseUrl !== undefined
          ? 'database'
          : base.sources.publicBaseUrl,
    },
  };
}

export function staticRuntimeProvider(value: RuntimeConfig): RuntimeConfigProvider {
  return {
    get: async () => value,
    refresh: async () => value,
    invalidate: () => undefined,
  };
}

export function createRuntimeConfigProvider(deps: {
  db: Db;
  cipher: TokenCipher;
  env?: NodeJS.ProcessEnv;
  ttlMs?: number;
  logger?: Logger;
}): RuntimeConfigProvider {
  const ttlMs = deps.ttlMs ?? 5_000;
  const env = deps.env ?? process.env;
  let cached: { value: RuntimeConfig; loadedAt: number } | null = null;

  const load = async (): Promise<RuntimeConfig> => {
    const { rows } = await deps.db.query<RuntimeRow>(
      `select google_client_id, google_client_secret, pubsub_topic, pubsub_audience,
              pubsub_service_account, ai_base_url, ai_api_key, ai_model, ai_timeout_ms,
              ai_daily_cap, discord_bot_token, discord_channel_id, discord_timeout_ms,
              discord_max_chunks, public_base_url, message_body_max_chars
         from runtime_config
        where id = 1`,
    );
    const row = rows[0] ?? null;
    const warnings: string[] = [];

    const decrypt = (
      value: string | null,
      label: string,
    ): string | null => {
      if (!value) return null;
      try {
        return deps.cipher.decrypt(value);
      } catch {
        warnings.push(
          `${label} could not be decrypted; check TOKEN_ENCRYPTION_KEY`,
        );
        return null;
      }
    };

    const config = resolveRuntime(
      row,
      env,
      {
        googleClientSecret: decrypt(
          row?.google_client_secret ?? null,
          'Google client secret',
        ),
        aiApiKey: decrypt(row?.ai_api_key ?? null, 'AI API key'),
        discordBotToken: decrypt(
          row?.discord_bot_token ?? null,
          'Discord bot token',
        ),
      },
      {
        googleClientSecret: row?.google_client_secret === '',
        aiApiKey: row?.ai_api_key === '',
        discordBotToken: row?.discord_bot_token === '',
      },
    );
    config.warnings.push(...warnings);
    if (warnings.length > 0) {
      deps.logger?.warn({ warnings }, 'runtime configuration warnings');
    }
    return config;
  };

  return {
    get: async () => {
      if (cached && Date.now() - cached.loadedAt < ttlMs) return cached.value;
      const value = await load();
      cached = { value, loadedAt: Date.now() };
      return value;
    },
    refresh: async () => {
      const value = await load();
      cached = { value, loadedAt: Date.now() };
      return value;
    },
    invalidate: () => {
      cached = null;
    },
  };
}