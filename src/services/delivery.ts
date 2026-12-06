import { deriveWebhookSecret } from '../crypto';
import type { Db } from '../db';
import type { Logger } from '../logger';
import { enqueueDelivery, type Queues } from '../queues';
import { assertPublicHttpsUrl } from '../security/url';
import { signLoopbackPayload } from '../security/webhookSignature';

export interface DeliveryDeps {
  db: Db;
  queues: Queues;
  logger: Logger;
  webhookSecretKey: Buffer;
  timeoutMs: number;
}

interface DeliveryContext {
  id: string;
  status: string;
  attempts: number;
  mailbox_id: string;
  email: string;
  target_url: string | null;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: Date;
}

export async function deliverWebhook(
  deps: DeliveryDeps,
  deliveryId: string,
  currentAttempt: number,
  maxAttempts: number,
): Promise<void> {
  const { rows } = await deps.db.query<DeliveryContext>(
    `select d.id,
            d.status,
            d.attempts,
            mb.id as mailbox_id,
            mb.email,
            mb.target_url,
            m.gmail_message_id,
            m.sender,
            m.subject,
            m.snippet,
            m.received_at
       from deliveries d
       join messages m on m.id = d.message_id
       join mailboxes mb on mb.id = m.mailbox_id
      where d.id = $1`,
    [deliveryId],
  );

  const delivery = rows[0];
  if (!delivery) {
    deps.logger.warn({ deliveryId }, 'delivery no longer exists');
    return;
  }
  if (delivery.status === 'delivered' || delivery.status === 'failed') {
    return;
  }

  try {
    if (!delivery.target_url) {
      throw new Error('mailbox has no target URL');
    }

    const target = await assertPublicHttpsUrl(delivery.target_url);
    const body = JSON.stringify({
      event: 'message.received',
      deliveryId: delivery.id,
      mailbox: { id: delivery.mailbox_id, email: delivery.email },
      message: {
        id: delivery.gmail_message_id,
        sender: delivery.sender,
        subject: delivery.subject,
        snippet: delivery.snippet,
        receivedAt: delivery.received_at.toISOString(),
      },
    });

    const secret = deriveWebhookSecret(
      deps.webhookSecretKey,
      delivery.mailbox_id,
    );
    const signed = signLoopbackPayload(secret, body);

    const response = await fetch(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs),
      headers: {
        'content-type': 'application/json',
        'user-agent': 'gmail-webhook/1.0',
        'x-webhook-id': delivery.id,
        'x-webhook-timestamp': String(signed.timestamp),
        'x-webhook-signature': signed.signature,
      },
      body,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `target redirected with ${response.status}; redirects are not followed`,
      );
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(
        `target responded with ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }

    await deps.db.query(
      `update deliveries
         set status = 'delivered', attempts = $2, last_error = null,
             next_retry_at = null, updated_at = now()
       where id = $1`,
      [delivery.id, currentAttempt],
    );
    deps.logger.info({ deliveryId }, 'webhook delivered');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finalAttempt = currentAttempt >= maxAttempts;
    const nextRetryAt = finalAttempt
      ? null
      : new Date(Date.now() + retryDelayMs(currentAttempt));

    await deps.db.query(
      `update deliveries
         set status = $2, attempts = $3, last_error = $4,
             next_retry_at = $5, updated_at = now()
       where id = $1`,
      [
        delivery.id,
        finalAttempt ? 'failed' : 'pending',
        currentAttempt,
        message,
        nextRetryAt,
      ],
    );

    deps.logger.warn(
      { deliveryId, attempt: currentAttempt, finalAttempt, err: message },
      'webhook delivery failed',
    );
    throw error;
  }
}

export async function enqueueDueDeliveries(
  deps: Pick<DeliveryDeps, 'db' | 'queues' | 'logger'>,
  limit = 100,
): Promise<number> {
  const { rows } = await deps.db.query<{ id: string }>(
    `select id
       from deliveries
      where status = 'pending'
        and (next_retry_at is null or next_retry_at <= now())
      order by created_at asc
      limit $1`,
    [limit],
  );

  let enqueued = 0;
  for (const row of rows) {
    try {
      await enqueueDelivery(deps.queues, row.id);
      enqueued += 1;
    } catch (error) {
      deps.logger.error({ err: error, deliveryId: row.id }, 'could not enqueue delivery');
    }
  }
  return enqueued;
}

export async function retryDelivery(
  db: Db,
  queues: Queues,
  ownerId: string,
  deliveryId: string,
): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update deliveries d
        set status = 'pending', next_retry_at = now(), updated_at = now()
       from messages m
       join mailboxes mb on mb.id = m.mailbox_id
      where d.id = $1
        and d.message_id = m.id
        and mb.owner_id = $2
      returning d.id`,
    [deliveryId, ownerId],
  );

  if (!rows[0]) return false;
  await enqueueDelivery(queues, rows[0].id);
  return true;
}

function retryDelayMs(attempt: number): number {
  const delay = 30_000 * 2 ** Math.max(0, attempt - 1);
  return Math.min(delay, 60 * 60 * 1000);
}
