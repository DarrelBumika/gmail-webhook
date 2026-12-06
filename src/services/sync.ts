import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import { isGmailNotFound } from '../gmail/parse';
import type { Logger } from '../logger';
import { enqueueDelivery, enqueueDiscord, type Queues } from '../queues';
import { mapWithConcurrency } from '../util';
import { getMailboxByIdAnyOwner, type MailboxRow } from './mailboxes';

export interface SyncDeps {
  db: Db;
  cipher: TokenCipher;
  gmail: GmailGateway;
  queues: Queues;
  logger: Logger;
  /** Queue a Discord notification for each newly stored message. */
  discordEnabled?: boolean;
}

export interface SyncResult {
  mode: 'history' | 'fallback' | 'skipped';
  inserted: number;
}

const MESSAGE_FETCH_CONCURRENCY = 5;

export async function syncMailbox(
  deps: SyncDeps,
  mailboxId: string,
): Promise<SyncResult> {
  const mailbox = await getMailboxByIdAnyOwner(deps.db, mailboxId);
  if (!mailbox || mailbox.status !== 'active') {
    return { mode: 'skipped', inserted: 0 };
  }

  let refreshToken: string;
  try {
    refreshToken = deps.cipher.decrypt(mailbox.encrypted_refresh_token);
  } catch (error) {
    deps.logger.error(
      { err: error, mailboxId },
      'could not decrypt refresh token',
    );
    throw error;
  }

  let messageIds: string[];
  let nextHistoryId: string;
  let mode: 'history' | 'fallback';

  try {
    const collected = await collectHistory(
      deps.gmail,
      refreshToken,
      mailbox.history_id,
    );
    messageIds = collected.messageIds;
    nextHistoryId = collected.historyId;
    mode = 'history';
  } catch (error) {
    if (!isGmailNotFound(error)) throw error;

    deps.logger.warn(
      { mailboxId, historyId: mailbox.history_id },
      'history id is stale; resyncing from last successful sync',
    );
    const fallback = await collectFallback(
      deps.gmail,
      refreshToken,
      mailbox,
    );
    messageIds = fallback.messageIds;
    nextHistoryId = fallback.historyId;
    mode = 'fallback';
  }

  const stored = await storeMessages(
    deps,
    mailbox,
    refreshToken,
    messageIds,
  );

  await deps.db.query(
    `update mailboxes
       set history_id = $2, last_synced_at = now(), status = 'active', updated_at = now()
     where id = $1`,
    [mailbox.id, nextHistoryId],
  );

  for (const deliveryId of stored.deliveryIds) {
    await enqueueDelivery(deps.queues, deliveryId);
  }

  if (deps.discordEnabled) {
    for (const messageId of stored.storedMessageIds) {
      try {
        await enqueueDiscord(deps.queues, messageId);
      } catch (error) {
        // A Discord problem must not fail the sync or block webhook delivery.
        deps.logger.error(
          { err: error, messageId },
          'could not enqueue discord notification',
        );
      }
    }
  }

  deps.logger.info(
    {
      mailboxId,
      mode,
      discovered: messageIds.length,
      inserted: stored.inserted,
      deliveries: stored.deliveryIds.length,
    },
    'mailbox sync complete',
  );

  return { mode, inserted: stored.inserted };
}

async function collectHistory(
  gmail: GmailGateway,
  refreshToken: string,
  startHistoryId: string,
): Promise<{ messageIds: string[]; historyId: string }> {
  const ids = new Set<string>();
  let pageToken: string | undefined;
  let latestHistoryId = startHistoryId;
  let firstPage = true;

  do {
    const page = await gmail.listHistory(
      refreshToken,
      startHistoryId,
      pageToken,
    );
    for (const id of page.messageIds) ids.add(id);
    // Only trust the first page's snapshot. Later pages can report a newer
    // history id, which would skip changes that arrived mid-pagination.
    if (firstPage) {
      if (page.historyId) latestHistoryId = page.historyId;
      firstPage = false;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  return { messageIds: [...ids], historyId: latestHistoryId };
}

async function collectFallback(
  gmail: GmailGateway,
  refreshToken: string,
  mailbox: MailboxRow,
): Promise<{ messageIds: string[]; historyId: string }> {
  // Read the profile before listing messages. Any message that arrives during
  // the fallback is then replayed by the next history sync and deduplicated.
  const profile = await gmail.getProfile(refreshToken);
  const since = mailbox.last_synced_at ?? mailbox.created_at;
  const messageIds = await gmail.listMessagesAfter(refreshToken, since);
  return { messageIds, historyId: profile.historyId };
}

async function storeMessages(
  deps: SyncDeps,
  mailbox: MailboxRow,
  refreshToken: string,
  messageIds: readonly string[],
): Promise<{ inserted: number; deliveryIds: string[]; storedMessageIds: string[] }> {
  let inserted = 0;
  const deliveryIds: string[] = [];
  const storedMessageIds: string[] = [];
  const shouldDeliver = mailbox.target_url !== null;

  await mapWithConcurrency(
    messageIds,
    MESSAGE_FETCH_CONCURRENCY,
    async (gmailMessageId) => {
      const metadata = await deps.gmail.getMessage(
        refreshToken,
        gmailMessageId,
      );
      if (!metadata) return;

      const { rows } = await deps.db.query<{
        message_id: string;
        delivery_id: string | null;
      }>(
        `with inserted as (
           insert into messages
             (mailbox_id, gmail_message_id, sender, subject, snippet, received_at)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (mailbox_id, gmail_message_id) do nothing
           returning id
         ), delivery as (
           insert into deliveries (message_id)
           select id from inserted where $7::boolean
           on conflict (message_id) do nothing
           returning id
         )
         select inserted.id as message_id, delivery.id as delivery_id
         from inserted
         left join delivery on true`,
        [
          mailbox.id,
          metadata.gmailMessageId,
          metadata.sender,
          metadata.subject,
          metadata.snippet,
          metadata.receivedAt,
          shouldDeliver,
        ],
      );

      const row = rows[0];
      if (!row) return;
      inserted += 1;
      storedMessageIds.push(row.message_id);
      if (row.delivery_id) deliveryIds.push(row.delivery_id);
    },
  );

  return { inserted, deliveryIds, storedMessageIds };
}
