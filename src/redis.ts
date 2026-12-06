import IORedis from 'ioredis';

export type RedisClient = IORedis;

export function createRedis(url: string): RedisClient {
  const redis = new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  return redis;
}
