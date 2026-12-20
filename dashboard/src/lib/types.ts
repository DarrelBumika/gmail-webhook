export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface Stats {
  messagesTotal: number;
  messagesLast24h: number;
  pending: number;
  delivered: number;
  failed: number;
  skipped: number;
  aiBudget: {
    usedToday: number;
    dailyCap: number;
  };
  queues: {
    delivery: QueueCounts;
    sync: QueueCounts;
  };
}

export interface QueueCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

export interface DeliverySummary {
  id: string;
  status: DeliveryStatus;
  failed_stage: string | null;
  attempts: number;
  last_error: string | null;
  ai_decision: string | null;
  ai_reason: string | null;
  discord_message_id: string | null;
  created_at: string;
  updated_at: string;
  message_id: string;
  subject: string;
  sender: string;
  received_at: string;
  mailbox_email: string;
}

export interface DeliveryDetail extends DeliverySummary {
  gmail_message_id: string;
  snippet: string;
  body_text: string;
  body_truncated: boolean;
  ai_output: string | null;
  ai_model: string | null;
  ai_raw: unknown;
  prompt_version: number | null;
}

export interface DeliveryList {
  deliveries: DeliverySummary[];
  total: number;
}

export interface Mailbox {
  id: string;
  email: string;
  status: string;
  historyId: string;
  watchExpiresAt: string;
  lastSyncedAt: string | null;
  createdAt: string;
  reconnectRequired: boolean;
  reconnectReason: string | null;
}

export interface MailboxList {
  mailboxes: Mailbox[];
}

export interface Settings {
  systemPrompt: string;
  userPromptTemplate: string;
  model: string;
  temperature: number;
  discordChannelId: string;
  enabled: boolean;
  version: number;
}

export interface SettingsResponse {
  settings: Settings;
}

export type ConfigSource = 'database' | 'environment' | 'default' | 'derived';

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

export interface ConfigResponse {
  config: ConfigView;
  followUps?: {
    reconnectRequired: number;
    watches: { mailboxId: string; email: string; ok: boolean; error?: string }[];
    warnings: string[];
  };
}

export interface ConfigTestResult {
  ok: boolean;
  latencyMs?: number;
  decision?: { notify: boolean; message: string; reason: string };
  bot?: { id: string; username: string };
  channel?: { id: string; name: string };
  messageId?: string;
  checks?: { name: string; ok: boolean; detail?: string }[];
  values?: {
    publicBaseUrl: string | null;
    redirectUri: string | null;
    pushEndpoint: string | null;
    audience: string | null;
    topic: string | null;
    serviceAccount: string | null;
  };
  error?: string;
}

export interface DiscordStatus {
  ok: boolean;
  channelId: string;
  detail?: string;
  bot?: { id: string; username: string };
  channel?: { id: string; name: string };
}
