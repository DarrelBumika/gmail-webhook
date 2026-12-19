export interface BudgetRedis {
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
}

export interface AiBudgetResult {
  allowed: boolean;
  used: number;
}

export interface AiBudgetStore {
  consume(dailyCap: number): Promise<AiBudgetResult>;
  usedToday(): Promise<number>;
}

const BUDGET_TTL_MS = 2 * 24 * 60 * 60 * 1000;

export function aiBudgetKey(now = new Date()): string {
  return `ai:budget:${now.toISOString().slice(0, 10)}`;
}

export function nextBudgetReset(now = new Date()): Date {
  const reset = new Date(now);
  reset.setUTCHours(24, 0, 0, 0);
  return reset;
}

export function createAiBudget(
  redis: BudgetRedis,
  now: () => Date = () => new Date(),
): AiBudgetStore {
  return {
    async consume(dailyCap) {
      const key = aiBudgetKey(now());
      const used = await redis.incr(key);
      if (used === 1) await redis.pexpire(key, BUDGET_TTL_MS);
      if (dailyCap > 0 && used > dailyCap) {
        const reverted = await redis.decr(key);
        return { allowed: false, used: reverted };
      }
      return { allowed: true, used };
    },

    async usedToday() {
      const raw = await redis.get(aiBudgetKey(now()));
      const parsed = Number(raw ?? 0);
      return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
    },
  };
}
