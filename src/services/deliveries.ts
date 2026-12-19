import { UnrecoverableError } from 'bullmq';
import type { Db } from '../db';
import { PermanentError, RetryableError } from '../errors';
import type { Logger } from '../logger';
import { redactText, runtimeSecrets } from '../redact';
import type { RuntimeConfigProvider } from '../runtime-config';
import { enqueueDelivery, type Queues } from '../queues';
import type { AiClient } from './ai';
import { nextBudgetReset, type AiBudgetStore } from './ai-budget';
import type { DiscordClient } from './discord';
import type { Settings } from './settings';

export interface DeliveryDeps {
  db: Db;
  logger: Logger;
  ai: AiClient;
  aiBudget: AiBudgetStore;
  discord: DiscordClient;
  settings: Settings;
  runtime: RuntimeConfigProvider;
}

export const BULK_MAIL_REASON = 'bulk mail';

interface DeliveryContext {
  id: string;
  status: string;
  ai_output: string | null;
  discord_message_id: string | null;
  discord_chunks_sent: number;
  gmail_message_id: string;
  sender: string;
  subject: string;
  received_at: Date;
  body_text: string;
  is_bulk: boolean;
  mailbox_email: string;
}

export async function deliverDelivery(
  deps: DeliveryDeps,
  deliveryId: string,
  currentAttempt: number,
  maxAttempts: number,
): Promise<void> {
  const { rows } = await deps.db.query<DeliveryContext>(
    `select d.id,
            d.status,
            d.ai_output,
            d.discord_message_id,
            d.discord_chunks_sent,
            m.gmail_message_id,
            m.sender,
            m.subject,
            m.received_at,
            m.body_text,
            m.is_bulk,
            mb.email as mailbox_email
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
  if (['delivered', 'failed', 'skipped'].includes(delivery.status)) return;
  if (!deps.settings.enabled) {
    deps.logger.debug({ deliveryId }, 'delivery paused');
    return;
  }

  if (delivery.is_bulk) {
    await deps.db.query(
      `update deliveries
          set status = 'skipped',
              ai_decision = 'skip',
              ai_reason = $2,
              ai_model = null,
              attempts = $3,
              last_error = null,
              next_retry_at = null,
              failed_stage = null,
              updated_at = now()
        where id = $1`,
      [delivery.id, BULK_MAIL_REASON, currentAttempt],
    );
    deps.logger.info({ deliveryId: delivery.id }, 'delivery skipped as bulk mail');
    return;
  }

  const runtime = await deps.runtime.get();
  if (!runtime.ai.configured || !runtime.discord.configured) {
    const missing = !runtime.ai.configured ? 'ai' : 'discord';
    await deps.db.query(
      `update deliveries
          set last_error = $2,
              next_retry_at = now() + interval '60 seconds',
              updated_at = now()
        where id = $1 and status = 'pending'`,
      [deliveryId, `not configured: ${missing}`],
    );
    deps.logger.info(
      { deliveryId, missing },
      'delivery waiting for configuration',
    );
    return;
  }

  let aiOutput = delivery.ai_output;

  try {
    if (!aiOutput) {
      const budget = await deps.aiBudget.consume(runtime.ai.dailyCap);
      if (!budget.allowed) {
        await deps.db.query(
          `update deliveries
              set last_error = $2,
                  next_retry_at = $3,
                  updated_at = now()
            where id = $1 and status = 'pending'`,
          [
            delivery.id,
            `daily AI budget reached (${budget.used}/${runtime.ai.dailyCap})`,
            nextBudgetReset(),
          ],
        );
        deps.logger.warn(
          {
            deliveryId: delivery.id,
            used: budget.used,
            dailyCap: runtime.ai.dailyCap,
          },
          'delivery deferred: daily AI budget reached',
        );
        return;
      }

      const decision = await deps.ai.analyze(
        {
          mailbox: delivery.mailbox_email,
          sender: delivery.sender,
          subject: delivery.subject,
          receivedAt: delivery.received_at,
          body: delivery.body_text,
        },
        deps.settings,
      );

      if (!decision.notify) {
        await deps.db.query(
          `update deliveries
              set status = 'skipped',
                  ai_decision = 'skip',
                  ai_reason = $2,
                  ai_model = $3,
                  prompt_version = $4,
                  attempts = $5,
                  last_error = null,
                  next_retry_at = null,
                  failed_stage = null,
                  updated_at = now()
            where id = $1`,
          [
            delivery.id,
            decision.reason,
            runtime.ai.model,
            deps.settings.version,
            currentAttempt,
          ],
        );
        deps.logger.info(
          { deliveryId: delivery.id, reason: decision.reason },
          'delivery skipped by AI',
        );
        return;
      }

      aiOutput = decision.message;
      await deps.db.query(
        `update deliveries
            set ai_output = $2,
                ai_decision = 'notify',
                ai_reason = $3,
                ai_model = $4,
                prompt_version = $5,
                attempts = $6,
                failed_stage = null,
                updated_at = now()
          where id = $1`,
        [
          delivery.id,
          aiOutput,
          decision.reason,
          runtime.ai.model,
          deps.settings.version,
          currentAttempt,
        ],
      );
    }

    if (!delivery.discord_message_id || delivery.discord_chunks_sent > 0) {
      const messageId = await deps.discord.post(
        runtime.discord.channelId!,
        aiOutput,
        {
          fromIndex: delivery.discord_chunks_sent,
          onChunk: async (progress) => {
            await deps.db.query(
              `update deliveries
                  set discord_message_id = coalesce(discord_message_id, $2),
                      discord_chunks_sent = $3,
                      updated_at = now()
                where id = $1`,
              [delivery.id, progress.messageId, progress.index + 1],
            );
          },
        },
      );
      await deps.db.query(
        `update deliveries
            set status = 'delivered',
                discord_message_id = coalesce(discord_message_id, $2),
                attempts = $3,
                last_error = null,
                next_retry_at = null,
                failed_stage = null,
                updated_at = now()
          where id = $1`,
        [delivery.id, messageId, currentAttempt],
      );
      deps.logger.info(
        { deliveryId: delivery.id, channelId: runtime.discord.channelId },
        'delivery posted to Discord',
      );
      return;
    }

    await deps.db.query(
      `update deliveries
          set status = 'delivered',
              attempts = $2,
              last_error = null,
              next_retry_at = null,
              failed_stage = null,
              updated_at = now()
        where id = $1`,
      [delivery.id, currentAttempt],
    );
  } catch (error) {
    const secrets = runtimeSecrets(runtime);
    const message = redactText(
      error instanceof Error ? error.message : String(error),
      secrets,
    );
    const permanent = error instanceof PermanentError;
    const finalAttempt = permanent || currentAttempt >= maxAttempts;
    const retryAfterMs =
      error instanceof RetryableError ? error.retryAfterMs : undefined;
    const nextRetryAt = finalAttempt
      ? null
      : new Date(
          Date.now() +
            Math.min(retryAfterMs ?? retryDelayMs(currentAttempt), 60 * 60 * 1000),
        );
    const failedStage = aiOutput ? 'discord' : 'ai';

    await deps.db.query(
      `update deliveries
          set status = $2,
              attempts = $3,
              last_error = $4,
              next_retry_at = $5,
              failed_stage = $6,
              updated_at = now()
        where id = $1`,
      [
        delivery.id,
        finalAttempt ? 'failed' : 'pending',
        currentAttempt,
        message,
        nextRetryAt,
        failedStage,
      ],
    );

    deps.logger.warn(
      {
        deliveryId: delivery.id,
        attempt: currentAttempt,
        failedStage,
        finalAttempt,
        err: message,
      },
      'delivery failed',
    );

    if (permanent) throw new UnrecoverableError(message);
    throw new RetryableError(message, retryAfterMs);
  }
}

function retryDelayMs(attempt: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 60 * 60 * 1000);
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
      deps.logger.error(
        { err: error, deliveryId: row.id },
        'could not enqueue delivery',
      );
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
        and d.status in ('pending', 'failed')
      returning d.id`,
    [deliveryId, ownerId],
  );

  if (!rows[0]) return false;
  await enqueueDelivery(queues, rows[0].id);
  return true;
}
