import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import type { Db } from '../src/db';
import { PermanentError, RetryableError } from '../src/errors';
import { createLogger } from '../src/logger';
import { deliveryBackoff } from '../src/queues';
import type { AiClient } from '../src/services/ai';
import type { AiBudgetStore } from '../src/services/ai-budget';
import { BULK_MAIL_REASON, deliverDelivery } from '../src/services/deliveries';
import {
  createDiscordClient,
  splitMessage,
  type DiscordClient,
} from '../src/services/discord';
import type { Settings } from '../src/services/settings';
import { jsonResponse, testConfig, testRuntime } from './support';

const runtime = testRuntime(testConfig());

interface DeliveryRow {
  id: string;
  status: string;
  ai_output: string | null;
  discord_message_id: string | null;
  discord_chunks_sent: number;
  gmail_message_id: string;
  sender: string;
  subject: string;
  received_at: Date;
  body_text: string;
  is_bulk: boolean;
  mailbox_email: string;
}

const settings: Settings = {
  systemPrompt: 'Triage.',
  userPromptTemplate: '{subject}\n{body}',
  temperature: 0.2,
  enabled: true,
  version: 2,
};

function deliveryRow(overrides: Partial<DeliveryRow> = {}): DeliveryRow {
  return {
    id: 'delivery-1',
    status: 'pending',
    ai_output: null,
    discord_message_id: null,
    discord_chunks_sent: 0,
    gmail_message_id: 'gmail-1',
    sender: 'Alice <alice@example.com>',
    subject: 'Hello',
    received_at: new Date('2026-01-01T00:00:00Z'),
    body_text: 'Full body text',
    is_bulk: false,
    mailbox_email: 'user@example.com',
    ...overrides,
  };
}

function createBudget(): AiBudgetStore {
  return {
    consume: vi.fn(async () => ({ allowed: true, used: 1 })),
    usedToday: vi.fn(async () => 1),
  };
}

function createDb(row: DeliveryRow | null): {
  db: Db;
  updates: Array<{ sql: string; params?: unknown[] }>;
} {
  const updates: Array<{ sql: string; params?: unknown[] }> = [];
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (sql.startsWith('select d.id')) {
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('update deliveries')) {
      updates.push({ sql, params });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as unknown as Db, updates };
}

function createAi(
  decision = {
    notify: true,
    message: 'Post this',
    reason: 'Important',
    raw: { notify: true },
  },
): AiClient {
  return { analyze: vi.fn(async () => decision) };
}

function createDiscord(messageId = 'message-1'): DiscordClient {
  return {
    post: vi.fn(async () => messageId),
    getBot: vi.fn(),
    getChannel: vi.fn(),
  };
}

const logger = createLogger('silent', 'test');

describe('deliverDelivery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('runs the AI and posts the result to Discord', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).toHaveBeenCalledWith(
      expect.objectContaining({
        mailbox: 'user@example.com',
        sender: 'Alice <alice@example.com>',
        body: 'Full body text',
      }),
      settings,
    );
    expect(discord.post).toHaveBeenCalledWith(
      '123456789012345678',
      'Post this',
      expect.objectContaining({ fromIndex: 0, onChunk: expect.any(Function) }),
    );

    const aiUpdate = updates.find((entry) => entry.sql.includes('ai_output = $2'));
    expect(aiUpdate?.params?.[1]).toBe('Post this');
    expect(aiUpdate?.params?.[4]).toBe(2);

    const delivered = updates.find((entry) =>
      entry.sql.includes("status = 'delivered'"),
    );
    expect(delivered?.params?.[1]).toBe('message-1');
  });

  it('keeps a delivery pending when AI is not configured', async () => {
    const { db, updates } = createDb(deliveryRow());
    const runtime = testRuntime(testConfig(), { clearAiApiKey: true });
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    const pending = updates.find((entry) => entry.sql.includes("status = 'pending'"));
    expect(pending?.params).toContain('not configured: ai');
  });

  it('keeps a delivery pending when Discord is not configured', async () => {
    const { db, updates } = createDb(deliveryRow());
    const runtime = testRuntime(testConfig(), { clearDiscordBotToken: true });
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    const pending = updates.find((entry) => entry.sql.includes("status = 'pending'"));
    expect(pending?.params).toContain('not configured: discord');
  });

  it('marks the delivery skipped when the AI declines', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi({
      notify: false,
      message: '',
      reason: 'Newsletter',
      raw: { notify: false },
    });
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(discord.post).not.toHaveBeenCalled();
    const skipped = updates.find((entry) => entry.sql.includes("status = 'skipped'"));
    expect(skipped?.params?.[1]).toBe('Newsletter');
  });

  it('does nothing while the pipeline is paused', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings: { ...settings, enabled: false }, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('resumes at Discord when the AI output already exists', async () => {
    const { db, updates } = createDb(
      deliveryRow({ ai_output: 'Already generated' }),
    );
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).toHaveBeenCalledWith(
      '123456789012345678',
      'Already generated',
      expect.objectContaining({ fromIndex: 0, onChunk: expect.any(Function) }),
    );
    expect(updates.some((entry) => entry.sql.includes("status = 'delivered'"))).toBe(
      true,
    );
  });

  it('keeps a Discord failure pending and records the stage', async () => {
    const { db, updates } = createDb(
      deliveryRow({ ai_output: 'Generated' }),
    );
    const discord = createDiscord();
    vi.mocked(discord.post).mockRejectedValueOnce(new Error('Discord 500'));

    await expect(
      deliverDelivery(
        { db, logger, ai: createAi(), aiBudget: createBudget(), discord, settings, runtime },
        'delivery-1',
        1,
        5,
      ),
    ).rejects.toThrow('Discord 500');

    const failure = updates.find((entry) =>
      entry.sql.includes('failed_stage = $6'),
    );
    expect(failure?.params?.[1]).toBe('pending');
    expect(failure?.params?.[5]).toBe('discord');
  });

  it('resumes after a partial Discord failure without duplicating posted chunks', async () => {
    const longMessage = 'z'.repeat(4000);
    const chunks = splitMessage(longMessage, 3);
    expect(chunks).toHaveLength(3);
    const posted: string[] = [];
    let fetchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        fetchCalls += 1;
        if (fetchCalls === 2) {
          return new Response('boom', { status: 500 });
        }
        posted.push(JSON.parse(init.body).content);
        return jsonResponse({ id: `discord-${fetchCalls}` });
      }),
    );
    const row = deliveryRow({ ai_output: longMessage });
    const query = vi.fn(async (text: string, params?: unknown[]) => {
      const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
      if (sql.startsWith('select d.id')) {
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (sql.startsWith('update deliveries')) {
        if (sql.includes('discord_chunks_sent = $3')) {
          row.discord_message_id ??= params?.[1] as string;
          row.discord_chunks_sent = params?.[2] as number;
        } else if (sql.includes("status = 'delivered'")) {
          row.status = 'delivered';
          row.discord_message_id ??= params?.[1] as string;
        } else if (sql.includes('failed_stage = $6')) {
          row.status = params?.[1] as string;
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const ai = createAi();
    const discord = createDiscordClient(runtime);
    const deps = {
      db: { query } as unknown as Db,
      logger,
      ai,
      aiBudget: createBudget(),
      discord,
      settings,
      runtime,
    };

    await expect(
      deliverDelivery(deps, 'delivery-1', 1, 5),
    ).rejects.toBeInstanceOf(RetryableError);
    expect(row.status).toBe('pending');
    expect(row.discord_message_id).toBe('discord-1');
    expect(row.discord_chunks_sent).toBe(1);
    expect(posted).toEqual([chunks[0]]);

    await deliverDelivery(deps, 'delivery-1', 2, 5);

    expect(row.status).toBe('delivered');
    expect(row.discord_message_id).toBe('discord-1');
    expect(posted).toEqual(chunks);
    expect(ai.analyze).not.toHaveBeenCalled();
  });

  it('records the AI stage when analysis fails', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi();
    vi.mocked(ai.analyze).mockRejectedValueOnce(new Error('AI 500'));

    await expect(
      deliverDelivery(
        { db, logger, ai, aiBudget: createBudget(), discord: createDiscord(), settings, runtime },
        'delivery-1',
        1,
        5,
      ),
    ).rejects.toThrow('AI 500');

    const failure = updates.find((entry) =>
      entry.sql.includes('failed_stage = $6'),
    );
    expect(failure?.params?.[5]).toBe('ai');
  });

  it('fails immediately on a permanent error', async () => {
    const { db, updates } = createDb(
      deliveryRow({ ai_output: 'Generated' }),
    );
    const discord = createDiscord();
    vi.mocked(discord.post).mockRejectedValueOnce(
      new PermanentError('Discord 403'),
    );

    await expect(
      deliverDelivery(
        { db, logger, ai: createAi(), aiBudget: createBudget(), discord, settings, runtime },
        'delivery-1',
        1,
        5,
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    const failure = updates.find((entry) =>
      entry.sql.includes('failed_stage = $6'),
    );
    expect(failure?.params?.[1]).toBe('failed');
  });

  it('marks the delivery failed after the final attempt', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi();
    vi.mocked(ai.analyze).mockRejectedValueOnce(new Error('AI timeout'));

    await expect(
      deliverDelivery(
        { db, logger, ai, aiBudget: createBudget(), discord: createDiscord(), settings, runtime },
        'delivery-1',
        5,
        5,
      ),
    ).rejects.toThrow('AI timeout');

    const failure = updates.find((entry) =>
      entry.sql.includes('failed_stage = $6'),
    );
    expect(failure?.params?.[1]).toBe('failed');
    expect(failure?.params?.[4]).toBeNull();
  });

  it('does not re-process a finished delivery', async () => {
    const { db, updates } = createDb(deliveryRow({ status: 'delivered' }));
    const ai = createAi();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: createBudget(), discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('skips bulk mail without calling the AI or spending budget', async () => {
    const { db, updates } = createDb(deliveryRow({ is_bulk: true }));
    const ai = createAi();
    const budget = createBudget();
    const discord = createDiscord();

    await deliverDelivery(
      { db, logger, ai, aiBudget: budget, discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(budget.consume).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    const skipped = updates.find((entry) => entry.sql.includes("status = 'skipped'"));
    expect(skipped?.params?.[1]).toBe(BULK_MAIL_REASON);
    expect(skipped?.params?.[2]).toBe(1);
  });

  it('defers a delivery until the next UTC day when the daily AI cap is reached', async () => {
    const { db, updates } = createDb(deliveryRow());
    const ai = createAi();
    const discord = createDiscord();
    const budget: AiBudgetStore = {
      consume: vi.fn(async () => ({ allowed: false, used: 200 })),
      usedToday: vi.fn(async () => 200),
    };

    await deliverDelivery(
      { db, logger, ai, aiBudget: budget, discord, settings, runtime },
      'delivery-1',
      1,
      5,
    );

    expect(ai.analyze).not.toHaveBeenCalled();
    expect(discord.post).not.toHaveBeenCalled();
    const deferred = updates.find((entry) =>
      entry.sql.includes('last_error = $2'),
    );
    expect(deferred?.params?.[1]).toBe('daily AI budget reached (200/200)');
    expect(deferred?.params?.[2]).toBeInstanceOf(Date);
    expect((deferred?.params?.[2] as Date).getUTCHours()).toBe(0);
    expect(deferred?.params?.[2]).not.toEqual(new Date());
  });
});

describe('deliveryBackoff', () => {
  it('grows exponentially from 30 seconds', () => {
    expect(deliveryBackoff(1)).toBe(30_000);
    expect(deliveryBackoff(2)).toBe(60_000);
    expect(deliveryBackoff(5)).toBe(480_000);
  });

  it('caps the delay at one hour', () => {
    expect(deliveryBackoff(10)).toBe(60 * 60 * 1000);
  });

  it('honors retry_after when the error carries it', () => {
    const error = new RetryableError('rate limited', 1500);
    expect(deliveryBackoff(1, 'custom', error)).toBe(1500);
    expect(
      deliveryBackoff(1, 'custom', new RetryableError('rate limited', 1e9)),
    ).toBe(60 * 60 * 1000);
  });

  it('falls back to exponential without retry_after', () => {
    expect(deliveryBackoff(3, 'custom', new RetryableError('timeout'))).toBe(
      120_000,
    );
    expect(deliveryBackoff(1, 'custom')).toBe(30_000);
  });
});
