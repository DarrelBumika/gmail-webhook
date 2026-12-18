import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { RetryableError } from './errors';

export type SyncReason = 'push' | 'fallback' | 'manual';

export interface SyncJob {
  mailboxId: string;
  reason: SyncReason;
}

export interface DeliveryJob {
  deliveryId: string;
}

export type SchedulerJobName =
  | 'renew-watches'
  | 'fallback-sync'
  | 'delivery-sweep'
  | 'retention-purge';

export interface SchedulerJob {
  name: SchedulerJobName;
}

export interface Queues {
  sync: Queue<SyncJob>;
  delivery: Queue<DeliveryJob>;
  scheduler: Queue<SchedulerJob>;
}

export function createQueues(redis: Redis): Queues {
  const prefix = 'gmail-webhook';
  return {
    sync: new Queue<SyncJob>('sync', {
      connection: redis,
      prefix,
    }),
    delivery: new Queue<DeliveryJob>('delivery', {
          connection: redis,
          prefix,
        }),
        scheduler: new Queue<SchedulerJob>('scheduler', {
          connection: redis,
          prefix,
        }),
  };
}

export async function enqueueSync(
  queues: Queues,
  mailboxId: string,
  reason: SyncReason,
): Promise<void> {
  await queues.sync.add(
    'sync-mailbox',
    { mailboxId, reason },
    {
      // The same id coalesces repeated push notifications while one is pending.
      jobId: `sync-${mailboxId}`,
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { count: 100 },
    },
  );
}

export async function enqueueDelivery(
  queues: Queues,
  deliveryId: string,
): Promise<void> {
  await queues.delivery.add(
    'deliver',
    { deliveryId },
    {
      // One queued/active job per delivery. The sweep and manual retries can
      // call this repeatedly without double-posting.
      jobId: `delivery-${deliveryId}`,
      attempts: 5,
      backoff: { type: 'custom', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { count: 100 },
    },
  );
}

export function deliveryBackoff(
  attemptsMade: number,
  type?: string,
  error?: Error,
): number {
  const retryAfterMs =
    error instanceof RetryableError ? error.retryAfterMs : undefined;
  if (type === 'custom' && retryAfterMs && retryAfterMs > 0) {
    return Math.min(retryAfterMs, 60 * 60 * 1000);
  }
  return Math.min(30_000 * 2 ** Math.max(0, attemptsMade - 1), 60 * 60 * 1000);
}

export async function registerSchedules(
  queues: Queues,
  config: {
    WATCH_RENEW_CRON: string;
    FALLBACK_SYNC_CRON: string;
    DELIVERY_SWEEP_CRON: string;
    RETENTION_PURGE_CRON: string;
  },
): Promise<void> {
  await queues.scheduler.upsertJobScheduler(
    'renew-watches',
    { pattern: config.WATCH_RENEW_CRON },
    { name: 'renew-watches', data: { name: 'renew-watches' } },
  );
  await queues.scheduler.upsertJobScheduler(
    'fallback-sync',
    { pattern: config.FALLBACK_SYNC_CRON },
    { name: 'fallback-sync', data: { name: 'fallback-sync' } },
  );
  await queues.scheduler.upsertJobScheduler(
    'delivery-sweep',
    { pattern: config.DELIVERY_SWEEP_CRON },
    { name: 'delivery-sweep', data: { name: 'delivery-sweep' } },
  );
  await queues.scheduler.upsertJobScheduler(
    'retention-purge',
    { pattern: config.RETENTION_PURGE_CRON },
    { name: 'retention-purge', data: { name: 'retention-purge' } },
  );
}
