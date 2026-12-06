import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';

export async function renewWatches(deps: {
  db: Db;
  cipher: TokenCipher;
  gmail: GmailGateway;
  logger: Logger;
  topicName: string;
}): Promise<number> {
  const { rows } = await deps.db.query<{ id: string; encrypted_refresh_token: string }>(
    "select id, encrypted_refresh_token from mailboxes where status = 'active'",
  );

  let renewed = 0;
  for (const mailbox of rows) {
    try {
      const refreshToken = deps.cipher.decrypt(mailbox.encrypted_refresh_token);
      const watch = await deps.gmail.watch(refreshToken, deps.topicName);
      await deps.db.query(
        `update mailboxes
           set watch_expires_at = $2, status = 'active', updated_at = now()
         where id = $1`,
        [mailbox.id, watch.expiration],
      );
      renewed += 1;
    } catch (error) {
      deps.logger.error(
        { err: error, mailboxId: mailbox.id },
        'watch renewal failed',
      );
    }
  }

  return renewed;
}
