import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

export type SyncReason = 'push' | 'fallback' | 'manual';

export interface SyncJob {
  mailboxId: string;
  reason: SyncReason;
}

export interface DeliveryJob {
  deliveryId: string;
}

export interface DiscordJob {
  messageId: string;
}

export type SchedulerJobName =
  | 'renew-watches'
  | 'fallback-sync'
  | 'delivery-sweep';

export interface SchedulerJob {
  name: SchedulerJobName;
}

export interface Queues {
  sync: Queue<SyncJob>;
  delivery: Queue<DeliveryJob>;
  discord: Queue<DiscordJob>;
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
    discord: new Queue<DiscordJob>('discord', {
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
      removeOnFail: true,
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
      // Delivery ids are intentionally unique per trigger so a manual retry is
      // not swallowed by a recently failed job with the same id.
      jobId: `delivery-${deliveryId}-${Date.now()}`,
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  );
}

export async function enqueueDiscord(
  queues: Queues,
  messageId: string,
): Promise<void> {
  await queues.discord.add(
    'notify',
    { messageId },
    {
      // One notification per stored message, even if sync enqueues it twice.
      jobId: `discord-${messageId}`,
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  );
}

export async function registerSchedules(
  queues: Queues,
  config: {
    WATCH_RENEW_CRON: string;
    FALLBACK_SYNC_CRON: string;
    DELIVERY_SWEEP_CRON: string;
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
}
