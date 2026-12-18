import type { Db } from '../db';

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface Pagination {
  limit: number;
  offset: number;
}

export interface MessageListRow {
  id: string;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: Date;
  mailbox_email: string;
  delivery_status: DeliveryStatus | null;
}

export interface DeliveryListRow {
  id: string;
  status: DeliveryStatus;
  failed_stage: string | null;
  attempts: number;
  last_error: string | null;
  ai_decision: string | null;
  ai_reason: string | null;
  discord_message_id: string | null;
  created_at: Date;
  updated_at: Date;
  message_id: string;
  subject: string;
  sender: string;
  received_at: Date;
  mailbox_email: string;
}

export interface DeliveryDetailRow extends DeliveryListRow {
  gmail_message_id: string;
  snippet: string;
  body_text: string;
  body_truncated: boolean;
  ai_output: string | null;
  ai_model: string | null;
  ai_raw: unknown;
  prompt_version: number | null;
}

export interface Stats {
  messagesTotal: number;
  messagesLast24h: number;
  pending: number;
  delivered: number;
  failed: number;
  skipped: number;
}

export async function listMessages(
  db: Db,
  ownerId: string,
  { limit, offset }: Pagination,
): Promise<{ messages: MessageListRow[]; total: number }> {
  const { rows } = await db.query<MessageListRow & { total: number }>(
    `select m.id,
            m.gmail_message_id,
            m.sender,
            m.subject,
            m.snippet,
            m.received_at,
            mb.email as mailbox_email,
            d.status as delivery_status,
            count(*) over()::int as total
       from messages m
       join mailboxes mb on mb.id = m.mailbox_id
       left join deliveries d on d.message_id = m.id
      where mb.owner_id = $1
      order by m.received_at desc
      limit $2 offset $3`,
    [ownerId, limit, offset],
  );

  return {
    messages: rows.map(({ total: _total, ...message }) => message),
    total: rows[0]?.total ?? 0,
  };
}

export async function listDeliveries(
  db: Db,
  ownerId: string,
  { limit, offset, status }: Pagination & { status?: DeliveryStatus },
): Promise<{ deliveries: DeliveryListRow[]; total: number }> {
  const { rows } = await db.query<DeliveryListRow & { total: number }>(
    `select d.id,
            d.status,
            d.failed_stage,
            d.attempts,
            d.last_error,
            d.ai_decision,
            d.ai_reason,
            d.discord_message_id,
            d.created_at,
            d.updated_at,
            m.id as message_id,
            m.subject,
            m.sender,
            m.received_at,
            mb.email as mailbox_email,
            count(*) over()::int as total
       from deliveries d
       join messages m on m.id = d.message_id
       join mailboxes mb on mb.id = m.mailbox_id
      where ($1::text is null or d.status = $1)
        and mb.owner_id = $2
      order by d.created_at desc
      limit $3 offset $4`,
    [status ?? null, ownerId, limit, offset],
  );

  return {
    deliveries: rows.map(({ total: _total, ...delivery }) => delivery),
    total: rows[0]?.total ?? 0,
  };
}

export async function getDeliveryDetail(
  db: Db,
  ownerId: string,
  id: string,
): Promise<DeliveryDetailRow | null> {
  const { rows } = await db.query<DeliveryDetailRow>(
    `select d.*,
            m.gmail_message_id,
            m.sender,
            m.subject,
            m.snippet,
            m.received_at,
            m.body_text,
            m.body_truncated,
            mb.email as mailbox_email
       from deliveries d
       join messages m on m.id = d.message_id
       join mailboxes mb on mb.id = m.mailbox_id
      where d.id = $1
        and mb.owner_id = $2`,
    [id, ownerId],
  );
  return rows[0] ?? null;
}

export async function getStats(
  db: Db,
  ownerId: string,
): Promise<Stats> {
  const { rows } = await db.query<Stats>(
    `select (select count(*)::int from messages m join mailboxes mb on mb.id = m.mailbox_id where mb.owner_id = $1) as "messagesTotal",
            (select count(*)::int
               from messages m
               join mailboxes mb on mb.id = m.mailbox_id
              where mb.owner_id = $1
                and m.received_at >= now() - interval '24 hours') as "messagesLast24h",
            count(*) filter (where status = 'pending')::int as pending,
            count(*) filter (where status = 'delivered')::int as delivered,
            count(*) filter (where status = 'failed')::int as failed,
            count(*) filter (where status = 'skipped')::int as skipped
       from deliveries d
       join messages m on m.id = d.message_id
       join mailboxes mb on mb.id = m.mailbox_id
      where mb.owner_id = $1`,
    [ownerId],
  );

  return (
    rows[0] ?? {
      messagesTotal: 0,
      messagesLast24h: 0,
      pending: 0,
      delivered: 0,
      failed: 0,
      skipped: 0,
    }
  );
}
