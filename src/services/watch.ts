import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';

export interface WatchRefreshResult {
  mailboxId: string;
  email: string;
  ok: boolean;
  error?: string;
}

export async function refreshWatches(deps: {
  db: Db;
  cipher: TokenCipher;
  gmail: GmailGateway;
  logger: Logger;
  topicName: string;
}): Promise<WatchRefreshResult[]> {
  const { rows } = await deps.db.query<{
    id: string;
    email: string;
    encrypted_refresh_token: string;
  }>(
    "select id, email, encrypted_refresh_token from mailboxes where status = 'active'",
  );

  const results: WatchRefreshResult[] = [];
  for (const mailbox of rows) {
    try {
      const refreshToken = deps.cipher.decrypt(mailbox.encrypted_refresh_token);
      const watch = await deps.gmail.watch(
        refreshToken,
        deps.topicName,
      );
      await deps.db.query(
        `update mailboxes
           set watch_expires_at = $2, status = 'active', updated_at = now()
         where id = $1`,
        [mailbox.id, watch.expiration],
      );
      results.push({ mailboxId: mailbox.id, email: mailbox.email, ok: true });
    } catch (error) {
      deps.logger.error(
        { err: error, mailboxId: mailbox.id },
        'watch renewal failed',
      );
      results.push({
        mailboxId: mailbox.id,
        email: mailbox.email,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}

export async function renewWatches(deps: {
  db: Db;
  cipher: TokenCipher;
  gmail: GmailGateway;
  logger: Logger;
  topicName: string;
}): Promise<number> {
  const results = await refreshWatches(deps);
  return results.filter((result) => result.ok).length;
}