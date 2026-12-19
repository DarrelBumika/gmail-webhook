import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermanentError, RetryableError } from '../src/errors';
import { createAiClient, extractJsonObject } from '../src/services/ai';
import type { Settings } from '../src/services/settings';
import { jsonResponse, testConfig, testRuntime } from './support';

const settings: Settings = {
  systemPrompt: 'Triage this email.',
  userPromptTemplate: 'From: {sender}\nSubject: {subject}\n\n{body}',
  temperature: 0.2,
  enabled: true,
  version: 3,
};

const input = {
  mailbox: 'user@example.com',
  sender: 'Alice <alice@example.com>',
  subject: 'Hello',
  receivedAt: new Date('2026-01-01T00:00:00Z'),
  body: 'Full body text',
};

function completion(content: string, status = 200): Response {
  return jsonResponse(
    { choices: [{ message: { content } }] },
    { status },
  );
}

describe('AI client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the rendered prompt and returns the decision', async () => {
    const fetchMock = vi.fn(async () =>
      completion(
        JSON.stringify({
          notify: true,
          message: 'Invoice received',
          reason: 'Financial message',
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const decision = await createAiClient(testRuntime(testConfig())).analyze(
      input,
      settings,
    );

    expect(decision).toEqual({
      notify: true,
      message: 'Invoice received',
      reason: 'Financial message',
      raw: {
        notify: true,
        message: 'Invoice received',
        reason: 'Financial message',
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.headers.authorization).toBe('Bearer test-ai-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('test-model');
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(512);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].content).toBe('Triage this email.');
    expect(body.messages[1].content).toContain('Alice <alice@example.com>');
    expect(body.messages[1].content).toContain('Full body text');
  });

  it('retries without temperature when a provider rejects it', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if ('temperature' in body) {
        return new Response('unsupported parameter: temperature', {
          status: 400,
        });
      }
      return completion(
        JSON.stringify({ notify: false, message: '', reason: 'ok' }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const decision = await createAiClient(testRuntime(testConfig())).analyze(
      input,
      settings,
    );

    expect(decision.notify).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(
      String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    expect(secondBody.temperature).toBeUndefined();
    expect(secondBody.response_format).toEqual({ type: 'json_object' });
  });

  it('drops both optional fields and caches the working capability', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.temperature !== undefined || body.response_format !== undefined) {
        return new Response('unsupported parameter', { status: 400 });
      }
      return completion(
        JSON.stringify({ notify: true, message: 'Post', reason: 'ok' }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = createAiClient(testRuntime(testConfig()));

    await client.analyze(input, settings);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const thirdBody = JSON.parse(
      String((fetchMock.mock.calls[2] as unknown as [string, RequestInit])[1].body),
    );
    expect(thirdBody).not.toHaveProperty('temperature');
    expect(thirdBody).not.toHaveProperty('response_format');
    expect(thirdBody.model).toBe('test-model');

    await client.analyze(input, settings);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const fourthBody = JSON.parse(
      String((fetchMock.mock.calls[3] as unknown as [string, RequestInit])[1].body),
    );
    expect(fourthBody).not.toHaveProperty('temperature');
    expect(fourthBody).not.toHaveProperty('response_format');
  });

  it('keeps a 400 permanent when the minimal request is still rejected', async () => {
    const fetchMock = vi.fn(
      async () => new Response('bad request', { status: 400 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(PermanentError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('accepts JSON wrapped in prose or fences', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        completion(
          'Here is the result:\n```json\n{"notify": false, "message": "", "reason": "newsletter"}\n```',
        ),
      ),
    );

    const decision = await createAiClient(testRuntime(testConfig())).analyze(
      input,
      settings,
    );
    expect(decision.notify).toBe(false);
    expect(decision.reason).toBe('newsletter');
  });

  it('rejects a response without JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => completion('I could not decide.')),
    );

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(RetryableError);
  });

  it('rejects a response with the wrong shape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => completion('{"notify": "yes"}')),
    );

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(RetryableError);
  });

  it('rejects a notification without a message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        completion('{"notify": true, "message": "  ", "reason": "test"}'),
      ),
    );

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(RetryableError);
  });

  it('treats auth and bad-request responses as permanent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('unauthorized', { status: 401 })),
    );

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(PermanentError);
  });

  it('retries rate limits and server errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('slow down', {
          status: 429,
          headers: { 'retry-after': '2' },
        }),
      ),
    );

    const error = await createAiClient(testRuntime(testConfig()))
      .analyze(input, settings)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as RetryableError).retryAfterMs).toBe(2000);
  });

  it('treats network failures as retryable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );

    await expect(
      createAiClient(testRuntime(testConfig())).analyze(input, settings),
    ).rejects.toBeInstanceOf(RetryableError);
  });
});

describe('extractJsonObject', () => {
  it('uses the first and last braces', () => {
    expect(extractJsonObject('a {"b": 1} c')).toEqual({ b: 1 });
  });

  it('fails when there is no object', () => {
    expect(() => extractJsonObject('none')).toThrow(RetryableError);
  });
});
