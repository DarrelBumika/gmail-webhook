export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface Stats {
  messagesTotal: number;
  messagesLast24h: number;
  pending: number;
  delivered: number;
  failed: number;
  skipped: number;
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

export interface MessageSummary {
  id: string;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: string;
  mailbox_email: string;
  delivery_status: DeliveryStatus | null;
}

export interface MessageList {
  messages: MessageSummary[];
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

export interface DiscordStatus {
  ok: boolean;
  channelId: string;
  detail?: string;
  bot?: { id: string; username: string };
  channel?: { id: string; name: string };
}
