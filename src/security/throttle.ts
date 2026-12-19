export const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
export const MAX_ATTEMPTS = 10;

export interface ThrottleRedis {
  incr(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
}

export interface ThrottleStore {
  isThrottled(key: string): Promise<boolean>;
  recordFailure(key: string): Promise<void>;
  clearFailures(key: string): Promise<void>;
}

function redisKey(key: string): string {
  return `auth:throttle:${key}`;
}

export function createRedisThrottle(redis: ThrottleRedis): ThrottleStore {
  return {
    async isThrottled(key) {
      const count = Number((await redis.get(redisKey(key))) ?? 0);
      return count >= MAX_ATTEMPTS;
    },

    async recordFailure(key) {
      const id = redisKey(key);
      await redis.incr(id);
      await redis.pexpire(id, THROTTLE_WINDOW_MS);
    },

    async clearFailures(key) {
      await redis.del(redisKey(key));
    },
  };
}
