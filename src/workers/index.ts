import { Worker, type Job } from 'bullmq';
import type { Config } from '../config';
import type { RuntimeConfigProvider } from '../runtime-config';
import type { TokenCipher } from '../crypto';
import type { Db } from '../db';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';
import {
  deliveryBackoff,
  enqueueSync,
  type DeliveryJob,
  type Queues,
  type SchedulerJob,
  type SyncJob,
} from '../queues';
import type { RedisClient } from '../redis';
import type { AiClient } from '../services/ai';
import type { AiBudgetStore } from '../services/ai-budget';
import { deliverDelivery, enqueueDueDeliveries } from '../services/deliveries';
import type { DiscordClient } from '../services/discord';
import { listActiveMailboxIds } from '../services/mailboxes';
import { readSettings } from '../services/settings';
import { purgeExpiredMessages } from '../services/retention';
import { syncMailbox } from '../services/sync';
import { renewWatches } from '../services/watch';

export interface WorkerDeps {
  config: Config;
  runtime: RuntimeConfigProvider;
  db: Db;
  queues: Queues;
  gmail: GmailGateway;
  ai: AiClient;
  aiBudget: AiBudgetStore;
  discord: DiscordClient;
  cipher: TokenCipher;
  logger: Logger;
  redis: RedisClient;
}

export function createWorkers(deps: WorkerDeps): Worker[] {
  const prefix = 'gmail-webhook';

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
      const settings = await readSettings(deps.db);
      const currentAttempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 5;
      await deliverDelivery(
        {
          db: deps.db,
          logger: deps.logger,
          ai: deps.ai,
          aiBudget: deps.aiBudget,
          discord: deps.discord,
          settings,
          runtime: deps.runtime,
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
      settings: { backoffStrategy: deliveryBackoff },
    },
  );

  const scheduler = new Worker<SchedulerJob>(
    'scheduler',
    async (job) => {
      switch (job.name) {
        case 'renew-watches': {
          const runtime = await deps.runtime.get();
          if (!runtime.pubsub.topic) {
            deps.logger.warn('watch renewal skipped: Pub/Sub topic is not configured');
            break;
          }
          const renewed = await renewWatches({
            db: deps.db,
            cipher: deps.cipher,
            gmail: deps.gmail,
            logger: deps.logger,
            topicName: runtime.pubsub.topic,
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
        case 'retention-purge': {
          const result = await purgeExpiredMessages(
            { db: deps.db, logger: deps.logger },
            deps.config.MESSAGE_RETENTION_DAYS,
          );
          if (result.messagesDeleted > 0) {
            deps.logger.info(result, 'retention purge complete');
          } else {
            deps.logger.debug(result, 'retention purge complete');
          }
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

  const workers = [sync, delivery, scheduler];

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
