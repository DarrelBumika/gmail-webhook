import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermanentError, RetryableError } from '../src/errors';
import {
  createDiscordClient,
  DISCORD_MESSAGE_LIMIT,
  splitMessage,
  type DiscordChunkProgress,
} from '../src/services/discord';
import { jsonResponse, testConfig, testRuntime } from './support';

describe('splitMessage', () => {
  it('keeps short content in one chunk', () => {
    expect(splitMessage('hello', 3)).toEqual(['hello']);
  });

  it('returns nothing for blank content', () => {
    expect(splitMessage('   ', 3)).toEqual([]);
  });

  it('splits on newlines and drops the newline', () => {
    const line = 'x'.repeat(1500);
    const chunks = splitMessage(`${line}\n${line}\n${line}`, 3);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.length <= DISCORD_MESSAGE_LIMIT)).toBe(
      true,
    );
    expect(chunks[0]).toBe(line);
    expect(chunks[1]).toBe(line);
  });

  it('caps chunks and marks the truncated tail', () => {
    const chunks = splitMessage('y'.repeat(9000), 2);
    expect(chunks).toHaveLength(2);
    expect(chunks[1].endsWith('…')).toBe(true);
    expect(chunks[1].length).toBeLessThanOrEqual(DISCORD_MESSAGE_LIMIT);
  });

  it('never splits a surrogate pair at a chunk boundary', () => {
    const emoji = '\u{1F600}';
    const content = 'x'.repeat(1899) + emoji + 'tail';
    const chunks = splitMessage(content, 3);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe('x'.repeat(1899));
    expect(chunks[1]).toBe(`${emoji}tail`);
  });
});

describe('Discord client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts with the bot token and disables mentions', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'message-1' }));
    vi.stubGlobal('fetch', fetchMock);

    const messageId = await createDiscordClient(testRuntime(testConfig())).post(
      '123456789012345678',
      'Hello **world**',
    );

    expect(messageId).toBe('message-1');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(url).toBe(
      'https://discord.com/api/v10/channels/123456789012345678/messages',
    );
    expect(init.headers.authorization).toBe('Bot test-discord-token');
    expect(JSON.parse(init.body)).toEqual({
      content: 'Hello **world**',
      allowed_mentions: { parse: [] },
    });
  });

  it('posts long content in multiple chunks', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'message-1' }));
    vi.stubGlobal('fetch', fetchMock);

    await createDiscordClient(testRuntime(testConfig())).post(
      '123456789012345678',
      'z'.repeat(4000),
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('resumes from a chunk index and reports progress per posted chunk', async () => {
    const content = 'z'.repeat(4000);
    const chunks = splitMessage(content, 3);
    expect(chunks).toHaveLength(3);
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        jsonResponse({ id: `message-${fetchMock.mock.calls.length}` }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const progress: DiscordChunkProgress[] = [];
    const messageId = await createDiscordClient(
      testRuntime(testConfig()),
    ).post('123456789012345678', content, {
      fromIndex: 1,
      onChunk: async (entry) => {
        progress.push(entry);
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(messageId).toBe('message-1');
    expect(progress).toEqual([
      { index: 1, total: 3, messageId: 'message-1' },
      { index: 2, total: 3, messageId: 'message-2' },
    ]);
    const bodies = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse(init?.body as string),
    );
    expect(bodies.map((body) => body.content)).toEqual(chunks.slice(1));
  });

  it('honors retry_after on a rate limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ retry_after: 1.5 }), { status: 429 }),
      ),
    );

    const error = await createDiscordClient(testRuntime(testConfig()))
      .post('123456789012345678', 'hello')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as RetryableError).retryAfterMs).toBe(1500);
  });

  it('treats an unknown channel or bad token as permanent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing access', { status: 403 })),
    );

    await expect(
      createDiscordClient(testRuntime(testConfig())).post('123456789012345678', 'hello'),
    ).rejects.toBeInstanceOf(PermanentError);
  });

  it('retries server errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    );

    await expect(
      createDiscordClient(testRuntime(testConfig())).post('123456789012345678', 'hello'),
    ).rejects.toBeInstanceOf(RetryableError);
  });

  it('reads bot and channel status', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/users/@me')
        ? jsonResponse({ id: 'bot-1', username: 'gmail-bot' })
        : jsonResponse({ id: '123456789012345678', name: 'inbox' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = createDiscordClient(testRuntime(testConfig()));
    await expect(client.getBot()).resolves.toEqual({
      id: 'bot-1',
      username: 'gmail-bot',
    });
    await expect(client.getChannel('123456789012345678')).resolves.toEqual({
      id: '123456789012345678',
      name: 'inbox',
    });
  });
});
