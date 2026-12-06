import { Worker, type Job } from 'bullmq';
import type { Config } from '../config';
import type { TokenCipher } from '../crypto';
import type { Db } from '../db';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';
import {
  enqueueSync,
  type DeliveryJob,
  type DiscordJob,
  type Queues,
  type SchedulerJob,
  type SyncJob,
} from '../queues';
import type { RedisClient } from '../redis';
import {
  deliverWebhook,
  enqueueDueDeliveries,
} from '../services/delivery';
import { sendDiscordNotification } from '../services/discord';
import { listActiveMailboxIds } from '../services/mailboxes';
import { syncMailbox } from '../services/sync';
import { renewWatches } from '../services/watch';

export interface WorkerDeps {
  config: Config;
  db: Db;
  queues: Queues;
  gmail: GmailGateway;
  cipher: TokenCipher;
  logger: Logger;
  redis: RedisClient;
  webhookSecretKey: Buffer;
}

export function createWorkers(deps: WorkerDeps): Worker[] {
  const prefix = 'gmail-webhook';
  const discordConfigured = Boolean(
    deps.config.DISCORD_BOT_TOKEN && deps.config.DISCORD_CHANNEL_ID,
  );

  const sync = new Worker<SyncJob>(
    'sync',
    async (job) => {
      await syncMailbox(
        {
          db: deps.db,
          cipher: deps.cipher,
          gmail: deps.gmail,
          queues: deps.queues,
          logger: deps.logger,
          discordEnabled: discordConfigured,
        },
        job.data.mailboxId,
      );
    },
    {
      connection: deps.redis,
      prefix,
      concurrency: deps.config.SYNC_CONCURRENCY,
    },
  );

  const delivery = new Worker<DeliveryJob>(
    'delivery',
    async (job) => {
      const currentAttempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 5;
      await deliverWebhook(
        {
          db: deps.db,
          queues: deps.queues,
          logger: deps.logger,
          webhookSecretKey: deps.webhookSecretKey,
          timeoutMs: deps.config.DELIVERY_TIMEOUT_MS,
        },
        job.data.deliveryId,
        currentAttempt,
        maxAttempts,
      );
    },
    {
      connection: deps.redis,
      prefix,
      concurrency: deps.config.DELIVERY_CONCURRENCY,
    },
  );

  const discord = discordConfigured
    ? new Worker<DiscordJob>(
        'discord',
        async (job) => {
          await sendDiscordNotification(
            {
              db: deps.db,
              logger: deps.logger,
              botToken: deps.config.DISCORD_BOT_TOKEN!,
              channelId: deps.config.DISCORD_CHANNEL_ID!,
              includeSnippet: deps.config.DISCORD_INCLUDE_SNIPPET,
              timeoutMs: deps.config.DELIVERY_TIMEOUT_MS,
            },
            job.data.messageId,
          );
        },
        {
          connection: deps.redis,
          prefix,
          // Discord rate limits per channel; keep this serial and ordered.
          concurrency: 1,
        },
      )
    : undefined;

  const scheduler = new Worker<SchedulerJob>(
    'scheduler',
    async (job) => {
      switch (job.name) {
        case 'renew-watches': {
          const renewed = await renewWatches({
            db: deps.db,
            cipher: deps.cipher,
            gmail: deps.gmail,
            logger: deps.logger,
            topicName: deps.config.PUBSUB_TOPIC,
          });
          deps.logger.info({ renewed }, 'watch renewal complete');
          break;
        }
        case 'fallback-sync': {
          const ids = await listActiveMailboxIds(deps.db);
          for (const id of ids) {
            await enqueueSync(deps.queues, id, 'fallback');
          }
          deps.logger.info({ mailboxes: ids.length }, 'fallback sync queued');
          break;
        }
        case 'delivery-sweep': {
          const enqueued = await enqueueDueDeliveries({
            db: deps.db,
            queues: deps.queues,
            logger: deps.logger,
          });
          deps.logger.info({ enqueued }, 'delivery sweep complete');
          break;
        }
      }
    },
    {
      connection: deps.redis,
      prefix,
      concurrency: 1,
    },
  );

  const workers = [sync, delivery, scheduler, ...(discord ? [discord] : [])];

  for (const worker of workers) {
    worker.on('failed', (job: Job | undefined, error) => {
      deps.logger.error(
        { err: error, queue: worker.name, jobId: job?.id },
        'queue job failed',
      );
    });
  }

  return workers;
}
