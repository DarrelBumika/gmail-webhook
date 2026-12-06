import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import type { Db } from '../src/db';
import { createLogger } from '../src/logger';
import {
  formatDiscordMessage,
  sendDiscordNotification,
} from '../src/services/discord';

const row = {
  email: 'me@example.com',
  sender: 'Alice <alice@example.com>',
  subject: 'Hello',
  snippet: 'First line',
  received_at: new Date('2026-01-01T00:00:00Z'),
};

function deps(rows: unknown[] = [row], includeSnippet = true) {
  const query = vi.fn(async () => ({ rows, rowCount: rows.length }));
  return {
    db: { query } as unknown as Db,
    logger: createLogger('silent', 'test'),
    botToken: 'bot-token',
    channelId: '123456789012345678',
    includeSnippet,
    timeoutMs: 1000,
  };
}

describe('formatDiscordMessage', () => {
  it('includes mailbox, sender, subject and snippet', () => {
    const text = formatDiscordMessage(row, true);
    expect(text).toContain('me@example.com');
    expect(text).toContain('**From:** Alice');
    expect(text).toContain('**Subject:** Hello');
    expect(text).toContain('> First line');
  });

  it('omits the snippet when disabled', () => {
    expect(formatDiscordMessage(row, false)).not.toContain('First line');
  });

  it('flattens, escapes and truncates untrusted text', () => {
    const text = formatDiscordMessage(
      {
        ...row,
        subject: '**bold**\n@everyone [x](http://evil)',
        snippet: 'a'.repeat(5000),
      },
      true,
    );
    expect(text).not.toContain('\n@everyone');
    expect(text).toContain('\\*\\*bold\\*\\*');
    expect(text.length).toBeLessThanOrEqual(2000);
  });
});

describe('sendDiscordNotification', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts to the channel with the bot token and no mentions', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await sendDiscordNotification(deps(), 'message-1');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      'https://discord.com/api/v10/channels/123456789012345678/messages',
    );
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bot bot-token',
    );
    const body = JSON.parse(init.body as string);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toContain('Hello');
  });

  it('skips quietly when the message no longer exists', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendDiscordNotification(deps([]), 'gone');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries rate limits and server errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 429, text: async () => '' })),
    );
    await expect(sendDiscordNotification(deps(), 'm')).rejects.toThrow(/429/);
    await expect(
      sendDiscordNotification(deps(), 'm'),
    ).rejects.not.toBeInstanceOf(UnrecoverableError);
  });

  it('does not retry auth or permission errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 403, text: async () => 'nope' })),
    );
    await expect(
      sendDiscordNotification(deps(), 'm'),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
