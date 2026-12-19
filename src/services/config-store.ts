import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';
import type {
  ConfigPatch,
  RuntimeConfigProvider,
} from '../runtime-config';
import { toConfigView, type ConfigView } from '../config-view';
import { refreshWatches, type WatchRefreshResult } from './watch';

type Column =
  | 'google_client_id'
  | 'google_client_secret'
  | 'pubsub_topic'
  | 'pubsub_audience'
  | 'pubsub_service_account'
  | 'ai_base_url'
  | 'ai_api_key'
  | 'ai_model'
  | 'ai_timeout_ms'
  | 'ai_daily_cap'
  | 'discord_bot_token'
  | 'discord_channel_id'
  | 'discord_timeout_ms'
  | 'discord_max_chunks'
  | 'public_base_url'
  | 'message_body_max_chars';

export type RuntimeColumnUpdate = Partial<
  Record<Column, string | number | null>
>;

export function patchToColumns(
  patch: ConfigPatch,
  cipher: TokenCipher,
): RuntimeColumnUpdate {
  const updates: RuntimeColumnUpdate = {};

  if (patch.googleClientId !== undefined) {
    updates.google_client_id = patch.googleClientId;
  }
  if (patch.clearGoogleClientSecret) {
    updates.google_client_secret = '';
  } else if (patch.googleClientSecret !== undefined) {
    updates.google_client_secret = cipher.encrypt(patch.googleClientSecret);
  }

  if (patch.pubsubTopic !== undefined) updates.pubsub_topic = patch.pubsubTopic;
  if (patch.pubsubAudience !== undefined) {
    updates.pubsub_audience = patch.pubsubAudience;
  }
  if (patch.pubsubServiceAccount !== undefined) {
    updates.pubsub_service_account = patch.pubsubServiceAccount;
  }

  if (patch.aiBaseUrl !== undefined) updates.ai_base_url = patch.aiBaseUrl;
  if (patch.clearAiApiKey) {
    updates.ai_api_key = '';
  } else if (patch.aiApiKey !== undefined) {
    updates.ai_api_key = cipher.encrypt(patch.aiApiKey);
  }
  if (patch.aiModel !== undefined) updates.ai_model = patch.aiModel;
  if (patch.aiTimeoutMs !== undefined) updates.ai_timeout_ms = patch.aiTimeoutMs;
  if (patch.aiDailyCap !== undefined) updates.ai_daily_cap = patch.aiDailyCap;

  if (patch.discordBotToken !== undefined) {
    updates.discord_bot_token = cipher.encrypt(patch.discordBotToken);
  }
  if (patch.clearDiscordBotToken) {
    updates.discord_bot_token = '';
  }
  if (patch.discordChannelId !== undefined) {
    updates.discord_channel_id = patch.discordChannelId;
  }
  if (patch.discordTimeoutMs !== undefined) {
    updates.discord_timeout_ms = patch.discordTimeoutMs;
  }
  if (patch.discordMaxChunks !== undefined) {
    updates.discord_max_chunks = patch.discordMaxChunks;
  }

  if (patch.publicBaseUrl !== undefined) {
    updates.public_base_url = patch.publicBaseUrl;
  }
  if (patch.messageBodyMaxChars !== undefined) {
    updates.message_body_max_chars = patch.messageBodyMaxChars;
  }

  return updates;
}

export async function writeRuntimeColumns(
  db: Db,
  updates: RuntimeColumnUpdate,
): Promise<void> {
  const entries = Object.entries(updates).filter(
    ([, value]) => value !== undefined,
  ) as [Column, string | number | null][];
  if (entries.length === 0) return;

  const assignments = entries
    .map(([column], index) => `${column} = $${index + 1}`)
    .join(', ');
  await db.query(
    `update runtime_config set ${assignments}, updated_at = now() where id = 1`,
    entries.map(([, value]) => value),
  );
}

export interface ConfigFollowUps {
  reconnectRequired: number;
  watches: WatchRefreshResult[];
  warnings: string[];
}

export interface ConfigUpdateDeps {
  db: Db;
  runtime: RuntimeConfigProvider;
  gmail: GmailGateway;
  cipher: TokenCipher;
  logger: Logger;
  ownerId: string;
}

export async function applyConfigPatch(
  deps: ConfigUpdateDeps,
  patch: ConfigPatch,
): Promise<{ config: ConfigView; followUps: ConfigFollowUps }> {
  const before = await deps.runtime.get();
  const updates = patchToColumns(patch, deps.cipher);
  await writeRuntimeColumns(deps.db, updates);
  const after = await deps.runtime.refresh();

  const warnings: string[] = [];
  let reconnectRequired = 0;
  const clientChanged =
    before.google.clientId !== after.google.clientId ||
    before.google.clientSecret !== after.google.clientSecret;

  if (clientChanged && before.google.clientId && before.google.clientSecret) {
    const result = await deps.db.query<{ id: string }>(
      `update mailboxes
          set reconnect_required = true,
              reconnect_reason = 'Google OAuth client changed',
              updated_at = now()
        where owner_id = $1 and status = 'active'
        returning id`,
      [deps.ownerId],
    );
    reconnectRequired = result.rowCount ?? 0;
    warnings.push(
      'Stored refresh tokens belong to the previous Google OAuth client. Reconnect each mailbox.',
    );
  }

  const watches: WatchRefreshResult[] = [];
  if (before.pubsub.topic !== after.pubsub.topic && after.pubsub.topic) {
    watches.push(
      ...(await refreshWatches({
        db: deps.db,
        cipher: deps.cipher,
        gmail: deps.gmail,
        logger: deps.logger,
        topicName: after.pubsub.topic,
      })),
    );
  }

  if (before.publicBaseUrl !== after.publicBaseUrl && after.publicBaseUrl) {
    warnings.push(
      'Update the OAuth redirect URI and the Pub/Sub push endpoint/audience in Google Cloud; Pub/Sub and OAuth will break until you do.',
    );
  }

  return { config: toConfigView(after), followUps: { reconnectRequired, watches, warnings } };
}