import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import { isGmailInvalidGrant, isGmailNotFound } from '../gmail/parse';
import type { Logger } from '../logger';
import { enqueueDelivery, type Queues } from '../queues';
import { mapWithConcurrency } from '../util';
import { getMailboxByIdAnyOwner, type MailboxRow } from './mailboxes';

export interface SyncDeps {
  db: Db;
  cipher: TokenCipher;
  gmail: GmailGateway;
  queues: Queues;
  logger: Logger;
}

export interface SyncResult {
  mode: 'history' | 'fallback' | 'skipped' | 'reconnect_required';
  inserted: number;
}

const MESSAGE_FETCH_CONCURRENCY = 5;

const RECONNECT_REASON =
  'Google refresh token expired or revoked (invalid_grant)';

export async function syncMailbox(
  deps: SyncDeps,
  mailboxId: string,
): Promise<SyncResult> {
  const mailbox = await getMailboxByIdAnyOwner(deps.db, mailboxId);
  if (
    !mailbox ||
    mailbox.status !== 'active' ||
    mailbox.reconnect_required
  ) {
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

  try {
    return await runSync(deps, mailbox, refreshToken);
  } catch (error) {
    if (!isGmailInvalidGrant(error)) throw error;
    await markReconnectRequired(deps, mailbox, error);
    return { mode: 'reconnect_required', inserted: 0 };
  }
}

async function runSync(
  deps: SyncDeps,
  mailbox: MailboxRow,
  refreshToken: string,
): Promise<SyncResult> {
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
      { mailboxId: mailbox.id, historyId: mailbox.history_id },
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

  deps.logger.info(
    {
      mailboxId: mailbox.id,
      mode,
      discovered: messageIds.length,
      inserted: stored.inserted,
      deliveries: stored.deliveryIds.length,
    },
    'mailbox sync complete',
  );

  return { mode, inserted: stored.inserted };
}

async function markReconnectRequired(
  deps: SyncDeps,
  mailbox: MailboxRow,
  error: unknown,
): Promise<void> {
  deps.logger.warn(
    { err: error, mailboxId: mailbox.id, email: mailbox.email },
    'refresh token is invalid; mailbox needs reconnect',
  );
  // status = 'error' also removes the mailbox from the fallback sweep, so a
  // revoked token is not retried every 15 minutes.
  await deps.db.query(
    `update mailboxes
        set status = 'error',
            reconnect_required = true,
            reconnect_reason = $2,
            updated_at = now()
      where id = $1`,
    [mailbox.id, RECONNECT_REASON],
  );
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
): Promise<{ inserted: number; deliveryIds: string[] }> {
  let inserted = 0;
  const deliveryIds: string[] = [];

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
        delivery_id: string;
      }>(
        `with inserted as (
           insert into messages
             (mailbox_id, gmail_message_id, sender, subject, snippet,
              received_at, body_text, body_truncated, is_bulk)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           on conflict (mailbox_id, gmail_message_id) do nothing
           returning id
         ), delivery as (
           insert into deliveries (message_id)
           select id from inserted
           returning id
         )
         select inserted.id as message_id, delivery.id as delivery_id
         from inserted
         join delivery on true`,
        [
          mailbox.id,
          metadata.gmailMessageId,
          metadata.sender,
          metadata.subject,
          metadata.snippet,
          metadata.receivedAt,
          metadata.bodyText,
          metadata.bodyTruncated,
          metadata.isBulk,
        ],
      );

      const row = rows[0];
      if (!row) return;
      inserted += 1;
      deliveryIds.push(row.delivery_id);
    },
  );

  return { inserted, deliveryIds };
}
