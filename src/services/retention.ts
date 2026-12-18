import type { Db } from '../db';
import type { Logger } from '../logger';

export interface RetentionDeps {
  db: Db;
  logger: Logger;
}

export interface RetentionResult {
  messagesDeleted: number;
}

// Deleting a message cascades to its delivery row and removes body_text,
// ai_output, ai_reason and ai_raw with it. A non-positive value disables purge.
export async function purgeExpiredMessages(
  deps: RetentionDeps,
  retentionDays: number,
): Promise<RetentionResult> {
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    deps.logger.debug({ retentionDays }, 'retention purge disabled');
    return { messagesDeleted: 0 };
  }

  const { rowCount } = await deps.db.query(
    `delete from messages
      where created_at < now() - ($1::int * interval '1 day')`,
    [retentionDays],
  );
  return { messagesDeleted: rowCount ?? 0 };
}
