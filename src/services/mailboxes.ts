import type { Db } from '../db';

export interface MailboxRow {
  id: string;
  owner_id: string;
  email: string;
  encrypted_refresh_token: string;
  history_id: string;
  watch_expires_at: Date;
  last_synced_at: Date | null;
  target_url: string | null;
  status: string;
  created_at: Date;
  updated_at: Date;
}

export interface PublicMailbox {
  id: string;
  email: string;
  status: string;
  historyId: string;
  watchExpiresAt: Date;
  lastSyncedAt: Date | null;
  targetUrl: string | null;
  createdAt: Date;
}

export function toPublicMailbox(row: MailboxRow): PublicMailbox {
  return {
    id: row.id,
    email: row.email,
    status: row.status,
    historyId: row.history_id,
    watchExpiresAt: row.watch_expires_at,
    lastSyncedAt: row.last_synced_at,
    targetUrl: row.target_url,
    createdAt: row.created_at,
  };
}

export async function getMailboxByEmail(
  db: Db,
  ownerId: string,
  email: string,
): Promise<MailboxRow | null> {
  const { rows } = await db.query<MailboxRow>(
    'select * from mailboxes where owner_id = $1 and email = $2',
    [ownerId, email],
  );
  return rows[0] ?? null;
}

export async function getMailboxById(
  db: Db,
  ownerId: string,
  id: string,
): Promise<MailboxRow | null> {
  const { rows } = await db.query<MailboxRow>(
    'select * from mailboxes where id = $1 and owner_id = $2',
    [id, ownerId],
  );
  return rows[0] ?? null;
}

export async function getMailboxByIdAnyOwner(
  db: Db,
  id: string,
): Promise<MailboxRow | null> {
  const { rows } = await db.query<MailboxRow>(
    'select * from mailboxes where id = $1',
    [id],
  );
  return rows[0] ?? null;
}

export async function listMailboxes(
  db: Db,
  ownerId: string,
): Promise<PublicMailbox[]> {
  const { rows } = await db.query<MailboxRow>(
    'select * from mailboxes where owner_id = $1 order by created_at asc',
    [ownerId],
  );
  return rows.map(toPublicMailbox);
}

export async function upsertMailbox(
  db: Db,
  input: {
    ownerId: string;
    email: string;
    encryptedRefreshToken: string;
    historyId: string;
    watchExpiresAt: Date;
  },
): Promise<MailboxRow> {
  const { rows } = await db.query<MailboxRow>(
    `insert into mailboxes
       (owner_id, email, encrypted_refresh_token, history_id, watch_expires_at, status)
     values ($1, $2, $3, $4, $5, 'active')
     on conflict (owner_id, email) do update set
       encrypted_refresh_token = excluded.encrypted_refresh_token,
       watch_expires_at = excluded.watch_expires_at,
       status = 'active',
       updated_at = now()
     returning *`,
    [
      input.ownerId,
      input.email,
      input.encryptedRefreshToken,
      input.historyId,
      input.watchExpiresAt,
    ],
  );
  return rows[0];
}

export async function updateTargetUrl(
  db: Db,
  ownerId: string,
  id: string,
  targetUrl: string | null,
): Promise<PublicMailbox | null> {
  const { rows } = await db.query<MailboxRow>(
    `update mailboxes
       set target_url = $3, updated_at = now()
     where id = $1 and owner_id = $2
     returning *`,
    [id, ownerId, targetUrl],
  );
  return rows[0] ? toPublicMailbox(rows[0]) : null;
}

export async function deleteMailbox(
  db: Db,
  ownerId: string,
  id: string,
): Promise<MailboxRow | null> {
  const { rows } = await db.query<MailboxRow>(
    'delete from mailboxes where id = $1 and owner_id = $2 returning *',
    [id, ownerId],
  );
  return rows[0] ?? null;
}

export async function listActiveMailboxIds(db: Db): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    "select id from mailboxes where status = 'active'",
  );
  return rows.map((row) => row.id);
}
