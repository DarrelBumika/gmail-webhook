import { UnrecoverableError } from 'bullmq';
import type { Db } from '../db';
import type { Logger } from '../logger';
import { enqueueDelivery, type Queues } from '../queues';
import { signHermesPayload } from '../security/hermesSignature';

export interface HermesDeliveryDeps {
  db: Db;
  logger: Logger;
  webhookUrl: string;
  webhookSecret?: string;
  timeoutMs: number;
}

interface DeliveryContext {
  id: string;
  status: string;
  mailbox_id: string;
  email: string;
  gmail_message_id: string;
  sender: string;
  subject: string;
  snippet: string;
  received_at: Date;
  body_text: string;
  body_truncated: boolean;
}

export interface HermesPayload {
  event_type: 'message.received';
  deliveryId: string;
  mailbox: { id: string; email: string };
  message: {
    id: string;
    sender: string;
    subject: string;
    snippet: string;
    receivedAt: string;
    body: { text: string; truncated: boolean };
  };
}

export function buildHermesPayload(
  delivery: DeliveryContext,
): HermesPayload {
  return {
    event_type: 'message.received',
    deliveryId: delivery.id,
    mailbox: { id: delivery.mailbox_id, email: delivery.email },
    message: {
      id: delivery.gmail_message_id,
      sender: delivery.sender,
      subject: delivery.subject,
      snippet: delivery.snippet,
      receivedAt: delivery.received_at.toISOString(),
      body: {
        text: delivery.body_text,
        truncated: delivery.body_truncated,
      },
    },
  };
}

/**
 * Forward one newly stored message to the Hermes agent webhook. Hermes is expected
 * to ack 202 once the agent run is admitted; from the bridge's point of view that
 * is the delivery. The bridge does not decide what the email means.
 */
export async function deliverHermes(
  deps: HermesDeliveryDeps,
  deliveryId: string,
  currentAttempt: number,
  maxAttempts: number,
): Promise<void> {
  const { rows } = await deps.db.query<DeliveryContext>(
    `select d.id,
            d.status,
            mb.id as mailbox_id,
            mb.email,
            m.gmail_message_id,
            m.sender,
            m.subject,
            m.snippet,
            m.received_at,
            m.body_text,
            m.body_truncated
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
    const body = JSON.stringify(buildHermesPayload(delivery));
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'gmail-hermes-bridge/1.0',
      'x-request-id': delivery.id,
    };
    if (deps.webhookSecret) {
      const signed = signHermesPayload(deps.webhookSecret, body);
      headers['x-webhook-signature-v2'] = signed.signature;
      headers['x-webhook-timestamp'] = String(signed.timestamp);
    }

    const response = await fetch(deps.webhookUrl, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs),
      headers,
      body,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Hermes redirected with ${response.status}; redirects are not followed`,
      );
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      const error = new Error(
        `Hermes responded with ${response.status}${detail ? `: ${detail}` : ''}`,
      );
      // A wrong route/secret or a bad payload will not fix itself on retry.
      if ([400, 401, 403, 404, 413, 422].includes(response.status)) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }

    await deps.db.query(
      `update deliveries
         set status = 'delivered', attempts = $2, last_error = null,
             next_retry_at = null, updated_at = now()
       where id = $1`,
      [delivery.id, currentAttempt],
    );
    deps.logger.info(
      { deliveryId: delivery.id, hermesUrl: deps.webhookUrl },
      'Hermes delivery accepted',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finalAttempt =
      currentAttempt >= maxAttempts || error instanceof UnrecoverableError;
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
      {
        deliveryId: delivery.id,
        attempt: currentAttempt,
        finalAttempt,
        err: message,
      },
      'Hermes delivery failed',
    );
    throw error;
  }
}

function retryDelayMs(attempt: number): number {
  const delay = 30_000 * 2 ** Math.max(0, attempt - 1);
  return Math.min(delay, 60 * 60 * 1000);
}

export async function enqueueDueDeliveries(
  deps: { db: Db; queues: Queues; logger: Logger },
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