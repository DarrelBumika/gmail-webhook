import type { RuntimeConfig, RuntimeConfigProvider } from '../runtime-config';
import { NotConfiguredError, PermanentError, RetryableError } from '../errors';
import { redactText, runtimeSecrets } from '../redact';

export interface DiscordIdentity {
  id: string;
  username: string;
}

export interface DiscordChannelInfo {
  id: string;
  name: string;
}

export interface DiscordChunkProgress {
  index: number;
  total: number;
  messageId: string;
}

export interface DiscordPostOptions {
  fromIndex?: number;
  onChunk?: (progress: DiscordChunkProgress) => Promise<void>;
}

export interface DiscordClient {
  post(
    channelId: string,
    content: string,
    options?: DiscordPostOptions,
  ): Promise<string>;
  getBot(): Promise<DiscordIdentity>;
  getChannel(channelId: string): Promise<DiscordChannelInfo>;
}

const API_BASE = 'https://discord.com/api/v10';
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 413, 422]);
export const DISCORD_MESSAGE_LIMIT = 1900;

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

// Never cut between a UTF-16 high and low surrogate.
function trimToCodePoint(text: string, end: number): number {
  if (end < text.length && isLowSurrogate(text.charCodeAt(end))) {
    return Math.max(0, end - 1);
  }
  return end;
}

export function splitMessage(content: string, maxChunks: number): string[] {
  const text = content.trim();
  if (!text) return [];

  const chunks: string[] = [];
  let rest = text;

  while (rest.length > DISCORD_MESSAGE_LIMIT && chunks.length < maxChunks) {
    let cut = rest.lastIndexOf('\n', DISCORD_MESSAGE_LIMIT);
    if (cut < DISCORD_MESSAGE_LIMIT * 0.6) {
      cut = rest.lastIndexOf(' ', DISCORD_MESSAGE_LIMIT);
    }
    if (cut < DISCORD_MESSAGE_LIMIT * 0.6) cut = DISCORD_MESSAGE_LIMIT;
    cut = trimToCodePoint(rest, cut);

    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  if (!rest) return chunks;

  const tail =
    rest.length <= DISCORD_MESSAGE_LIMIT
      ? rest
      : `${rest.slice(0, trimToCodePoint(rest, DISCORD_MESSAGE_LIMIT - 1))}…`;

  if (chunks.length >= maxChunks) {
    const last = chunks[chunks.length - 1] ?? '';
    const end = trimToCodePoint(last, DISCORD_MESSAGE_LIMIT - 1);
    chunks[chunks.length - 1] = `${last.slice(0, end)}…`;
  } else {
    chunks.push(tail);
  }

  return chunks;
}

export function createDiscordClient(
  runtime: RuntimeConfigProvider,
): DiscordClient {
  async function withConfig<T>(
    fn: (config: RuntimeConfig) => Promise<T>,
  ): Promise<T> {
    const config = await runtime.get();
    if (!config.discord.configured) throw new NotConfiguredError('discord');
    return fn(config);
  }

  async function request<T>(
    config: RuntimeConfig,
    path: string,
    init: { method?: string; body?: string } = {},
  ): Promise<T> {
    const secrets = runtimeSecrets(config);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: init.method ?? 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(config.discord.timeoutMs),
        headers: {
          authorization: `Bot ${config.discord.botToken}`,
          'content-type': 'application/json',
        },
        body: init.body,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RetryableError(
        `Discord request failed: ${redactText(message, secrets)}`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      throw new PermanentError(
        'Discord redirected with 3xx; redirects are not followed',
      );
    }

    if (!response.ok) {
      if (response.status === 429) {
        const text = await response.text().catch(() => '');
        let retryAfterMs: number | undefined;
        try {
          const parsed = JSON.parse(text) as { retry_after?: number };
          if (typeof parsed.retry_after === 'number') {
            retryAfterMs = parsed.retry_after * 1000;
          }
        } catch {
          // Keep the generic message when the body is not JSON.
        }
        throw new RetryableError('Discord rate limited', retryAfterMs);
      }

      const message = `Discord responded with ${response.status}`;
      if (PERMANENT_STATUS.has(response.status)) {
        throw new PermanentError(message);
      }
      throw new RetryableError(message);
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    async post(channelId, content, options = {}) {
      return withConfig(async (config) => {
        const chunks = splitMessage(content, config.discord.maxChunks);
        if (chunks.length === 0) {
          throw new PermanentError('Discord message is empty');
        }

        const fromIndex = Math.max(
          0,
          Math.min(options.fromIndex ?? 0, chunks.length),
        );
        let firstId = '';
        for (let index = fromIndex; index < chunks.length; index += 1) {
          const message = await request<{ id: string }>(
            config,
            `/channels/${encodeURIComponent(channelId)}/messages`,
            {
              method: 'POST',
              body: JSON.stringify({
                content: chunks[index],
                allowed_mentions: { parse: [] },
              }),
            },
          );
          if (!firstId) firstId = message.id;
          await options.onChunk?.({
            index,
            total: chunks.length,
            messageId: message.id,
          });
        }
        return firstId;
      });
    },

    getBot() {
      return withConfig((config) =>
        request<DiscordIdentity>(config, '/users/@me'),
      );
    },

    getChannel(channelId) {
      return withConfig((config) =>
        request<DiscordChannelInfo>(
          config,
          `/channels/${encodeURIComponent(channelId)}`,
        ),
      );
    },
  };
}