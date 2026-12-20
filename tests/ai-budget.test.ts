import { describe, expect, it } from 'vitest';
import {
  aiBudgetKey,
  createAiBudget,
  nextBudgetReset,
  type BudgetRedis,
} from '../src/services/ai-budget';

function createFakeRedis(): BudgetRedis & {
  values: Map<string, number>;
  ttls: Map<string, number>;
} {
  const values = new Map<string, number>();
  const ttls = new Map<string, number>();
  return {
    values,
    ttls,
    async incr(key) {
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
    async decr(key) {
      const next = (values.get(key) ?? 0) - 1;
      values.set(key, next);
      return next;
    },
    async pexpire(key, milliseconds) {
      ttls.set(key, milliseconds);
      return 1;
    },
    async get(key) {
      return values.has(key) ? String(values.get(key)) : null;
    },
  };
}

describe('AI daily budget', () => {
  it('allows calls up to the cap and reverts the overflow increment', async () => {
    const redis = createFakeRedis();
    const budget = createAiBudget(redis);

    expect(await budget.consume(2)).toEqual({ allowed: true, used: 1 });
    expect(await budget.consume(2)).toEqual({ allowed: true, used: 2 });
    expect(await budget.consume(2)).toEqual({ allowed: false, used: 2 });
    expect(await budget.consume(2)).toEqual({ allowed: false, used: 2 });
    expect(await budget.usedToday()).toBe(2);
    expect(redis.ttls.size).toBe(1);
  });

  it('treats a zero cap as unlimited', async () => {
    const redis = createFakeRedis();
    const budget = createAiBudget(redis);

    for (let index = 0; index < 5; index += 1) {
      expect(await budget.consume(0)).toEqual({ allowed: true, used: index + 1 });
    }
    expect(await budget.usedToday()).toBe(5);
  });

  it('shares the counter and rolls over at UTC midnight', async () => {
    const redis = createFakeRedis();
    let current = new Date('2026-12-18T23:59:59Z');
    const budget = createAiBudget(redis, () => current);

    expect(aiBudgetKey(current)).toBe('ai:budget:2026-12-18');
    expect(await budget.consume(1)).toEqual({ allowed: true, used: 1 });
    expect((await budget.consume(1)).allowed).toBe(false);

    current = new Date('2026-12-19T00:00:00Z');
    expect(await budget.usedToday()).toBe(0);
    expect(await budget.consume(1)).toEqual({ allowed: true, used: 1 });
    expect(await budget.usedToday()).toBe(1);
  });

  it('computes the next reset at UTC midnight', () => {
    expect(
      nextBudgetReset(new Date('2026-12-18T23:59:59Z')).toISOString(),
    ).toBe('2026-12-19T00:00:00.000Z');
    expect(
      nextBudgetReset(new Date('2026-12-18T00:00:00Z')).toISOString(),
    ).toBe('2026-12-19T00:00:00.000Z');
  });
});
