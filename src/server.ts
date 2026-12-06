import 'dotenv/config';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { Worker } from 'bullmq';
import { createApp } from './app';
import { isLoopbackHost, loadConfig, type Config } from './config';
import {
  parseEncryptionKey,
  TokenCipher,
  deriveStateKey,
} from './crypto';
import { createDb } from './db';
import { createGmailGateway } from './gmail/client';
import { createLogger } from './logger';
import { createQueues, registerSchedules } from './queues';
import { createRedis } from './redis';
import { createPubSubVerifier } from './security/pubsub';
import type { Logger } from './logger';
import { withTimeout } from './util';
import { createWorkers } from './workers';

function logHermesStartupWarning(config: Config, logger: Logger): void {
  if (!(existsSync('/.dockerenv') || existsSync('/.containerenv'))) return;
  const url = new URL(config.HERMES_WEBHOOK_URL);
  if (!isLoopbackHost(url.hostname)) return;
  logger.warn(
    { hermesOrigin: url.origin },
    'HERMES_WEBHOOK_URL uses loopback inside a container; 127.0.0.1 is this container. ' +
      'Set a host-reachable URL (for example host.docker.internal) or a compose service name, ' +
      'and make sure Hermes listens on 0.0.0.0.',
  );
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL, config.NODE_ENV);
  logHermesStartupWarning(config, logger);

  const encryptionKey = parseEncryptionKey(config.TOKEN_ENCRYPTION_KEY);
  const cipher = new TokenCipher(encryptionKey);
  const stateKey = deriveStateKey(encryptionKey);

  const db = createDb(config.DATABASE_URL);
  const redis = createRedis(config.REDIS_URL);
  redis.on('error', (error) => {
    logger.error({ err: error }, 'redis connection error');
  });

  const queues = createQueues(redis);
  const gmail = createGmailGateway(config);
  const pubsubVerifier = createPubSubVerifier(config);

  let server: Server | undefined;
  let workers: Worker[] = [];
  let workerRedis: ReturnType<typeof createRedis> | undefined;

  if (config.PROCESS_ROLE !== 'worker') {
    const app = createApp({
      config,
      db,
      queues,
      gmail,
      cipher,
      pubsubVerifier,
      logger,
      stateKey,
      healthCheck: async () => {
        await withTimeout(db.query('select 1'), 2000, 'database health check timed out');
        await withTimeout(redis.ping(), 2000, 'redis health check timed out');
      },
    });

    server = app.listen(config.PORT, () => {
      logger.info(
        { port: config.PORT, role: config.PROCESS_ROLE },
        'API listening',
      );
    });
  }

  if (config.PROCESS_ROLE !== 'api') {
    workerRedis = createRedis(config.REDIS_URL);
    workerRedis.on('error', (error) => {
      logger.error({ err: error }, 'worker redis connection error');
    });
    workers = createWorkers({
      config,
      db,
      queues,
      gmail,
      cipher,
      logger,
      redis: workerRedis,
    });
    await registerSchedules(queues, config);
    logger.info(
      {
        role: config.PROCESS_ROLE,
        syncConcurrency: config.SYNC_CONCURRENCY,
        deliveryConcurrency: config.DELIVERY_CONCURRENCY,
      },
      'workers started',
    );
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');

    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await Promise.all(workers.map((worker) => worker.close()));
    await Promise.all([
      queues.sync.close(),
      queues.delivery.close(),
      queues.scheduler.close(),
    ]);
    await workerRedis?.quit().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    await db.end();
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      shutdown(signal)
        .then(() => process.exit(0))
        .catch((error) => {
          logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        });
    });
  }

  process.on('unhandledRejection', (error) => {
    logger.error({ err: error }, 'unhandled rejection');
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
