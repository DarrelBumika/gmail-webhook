import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRedisThrottle,
  MAX_ATTEMPTS,
  THROTTLE_WINDOW_MS,
  type ThrottleRedis,
} from '../src/security/throttle';

class FakeRedis implements ThrottleRedis {
  private entries = new Map<
    string,
    { count: number; expiresAt: number | null }
  >();

  async incr(key: string): Promise<number> {
    const entry = this.current(key) ?? { count: 0, expiresAt: null };
    entry.count += 1;
    this.entries.set(key, entry);
    return entry.count;
  }

  async pexpire(key: string, milliseconds: number): Promise<number> {
    const entry = this.current(key);
    if (!entry) return 0;
    entry.expiresAt = Date.now() + milliseconds;
    return 1;
  }

  async get(key: string): Promise<string | null> {
    const entry = this.current(key);
    return entry ? String(entry.count) : null;
  }

  async del(key: string): Promise<number> {
    return this.entries.delete(key) ? 1 : 0;
  }

  private current(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }
}

describe('createRedisThrottle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shares failures across store instances until the window expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const redis = new FakeRedis();
    const first = createRedisThrottle(redis);
    const second = createRedisThrottle(redis);

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      await first.recordFailure('login:1.2.3.4');
    }
    await expect(second.isThrottled('login:1.2.3.4')).resolves.toBe(false);

    await first.recordFailure('login:1.2.3.4');
    await expect(second.isThrottled('login:1.2.3.4')).resolves.toBe(true);

    vi.advanceTimersByTime(THROTTLE_WINDOW_MS);
    await expect(second.isThrottled('login:1.2.3.4')).resolves.toBe(false);
  });

  it('clears failures for a key without touching others', async () => {
    const redis = new FakeRedis();
    const throttle = createRedisThrottle(redis);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await throttle.recordFailure('api-key:1.2.3.4');
      await throttle.recordFailure('api-key:5.6.7.8');
    }

    await throttle.clearFailures('api-key:1.2.3.4');

    await expect(throttle.isThrottled('api-key:1.2.3.4')).resolves.toBe(false);
    await expect(throttle.isThrottled('api-key:5.6.7.8')).resolves.toBe(true);
  });
});
