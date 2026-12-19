import type { ConfigSource, RuntimeConfig } from './runtime-config';

export interface FieldView {
  value: string | null;
  source: ConfigSource;
  configured: boolean;
}

export interface NumberFieldView {
  value: number;
  source: ConfigSource;
  configured: boolean;
}

export interface SecretView {
  configured: boolean;
  last4: string | null;
  source: ConfigSource;
}

export interface DerivedView {
  value: string | null;
  source: ConfigSource;
}

export interface ConfigView {
  sections: {
    google: {
      clientId: FieldView;
      clientSecret: SecretView;
      redirectUri: DerivedView;
      configured: boolean;
    };
    pubsub: {
      topic: FieldView;
      audience: FieldView;
      serviceAccount: FieldView;
      verify: { value: boolean; source: ConfigSource };
      pushEndpoint: DerivedView;
      configured: boolean;
    };
    ai: {
      baseUrl: FieldView;
      apiKey: SecretView;
      model: FieldView;
      timeoutMs: NumberFieldView;
      dailyCap: NumberFieldView;
      configured: boolean;
    };
    discord: {
      botToken: SecretView;
      channelId: FieldView;
      timeoutMs: NumberFieldView;
      maxChunks: NumberFieldView;
      configured: boolean;
    };
    general: {
      publicBaseUrl: FieldView;
      dashboardUrl: DerivedView;
      messageBodyMaxChars: NumberFieldView;
    };
  };
  warnings: string[];
}

function field(value: string | null, source: ConfigSource): FieldView {
  return { value, source, configured: Boolean(value) };
}

function numberField(
  value: number,
  source: ConfigSource,
): NumberFieldView {
  return { value, source, configured: Number.isFinite(value) && value > 0 };
}

function secret(value: string | null, source: ConfigSource): SecretView {
  return {
    configured: Boolean(value),
    last4: value ? value.slice(-4) : null,
    source,
  };
}

function derivedSource(
  value: string | null,
  publicBaseUrl: string | null,
  suffix: string,
): ConfigSource {
  if (value && publicBaseUrl && value === `${publicBaseUrl}${suffix}`) {
    return 'derived';
  }
  return value ? 'environment' : 'default';
}

export function toConfigView(config: RuntimeConfig): ConfigView {
  return {
    sections: {
      google: {
        clientId: field(config.google.clientId, config.sources.googleClientId),
        clientSecret: secret(
          config.google.clientSecret,
          config.sources.googleClientSecret,
        ),
        redirectUri: {
          value: config.google.redirectUri,
          source: derivedSource(
            config.google.redirectUri,
            config.publicBaseUrl,
            '/auth/google/callback',
          ),
        },
        configured: config.google.configured,
      },
      pubsub: {
        topic: field(config.pubsub.topic, config.sources.pubsubTopic),
        audience: field(config.pubsub.audience, config.sources.pubsubAudience),
        serviceAccount: field(
          config.pubsub.serviceAccount,
          config.sources.pubsubServiceAccount,
        ),
        verify: { value: config.pubsub.verify, source: 'environment' },
        pushEndpoint: {
          value: config.pubsub.pushEndpoint,
          source: derivedSource(
            config.pubsub.pushEndpoint,
            config.publicBaseUrl,
            '/webhook/gmail',
          ),
        },
        configured: config.pubsub.configured,
      },
      ai: {
        baseUrl: field(config.ai.baseUrl, config.sources.aiBaseUrl),
        apiKey: secret(config.ai.apiKey, config.sources.aiApiKey),
        model: field(config.ai.model, config.sources.aiModel),
        timeoutMs: numberField(config.ai.timeoutMs, config.sources.aiTimeoutMs),
        dailyCap: {
          value: config.ai.dailyCap,
          source: config.sources.aiDailyCap,
          configured: config.ai.dailyCap >= 0,
        },
        configured: config.ai.configured,
      },
      discord: {
        botToken: secret(
          config.discord.botToken,
          config.sources.discordBotToken,
        ),
        channelId: field(
          config.discord.channelId,
          config.sources.discordChannelId,
        ),
        timeoutMs: numberField(
          config.discord.timeoutMs,
          config.sources.discordTimeoutMs,
        ),
        maxChunks: numberField(
          config.discord.maxChunks,
          config.sources.discordMaxChunks,
        ),
        configured: config.discord.configured,
      },
      general: {
        publicBaseUrl: field(
          config.publicBaseUrl,
          config.sources.publicBaseUrl,
        ),
        dashboardUrl: {
          value: config.dashboardUrl,
          source: derivedSource(
            config.dashboardUrl,
            config.publicBaseUrl,
            '/dashboard',
          ),
        },
        messageBodyMaxChars: numberField(
          config.messageBodyMaxChars,
          config.sources.messageBodyMaxChars,
        ),
      },
    },
    warnings: config.warnings,
  };
}