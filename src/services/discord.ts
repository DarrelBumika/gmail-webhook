import type { Config } from '../config';
import { PermanentError, RetryableError } from '../errors';

export interface DiscordIdentity {
  id: string;
  username: string;
}

export interface DiscordChannelInfo {
  id: string;
  name: string;
}

export interface DiscordClient {
  post(channelId: string, content: string): Promise<string>;
  getBot(): Promise<DiscordIdentity>;
  getChannel(channelId: string): Promise<DiscordChannelInfo>;
}

const API_BASE = 'https://discord.com/api/v10';
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 413, 422]);
export const DISCORD_MESSAGE_LIMIT = 1900;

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

    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  if (!rest) return chunks;

  const tail =
    rest.length <= DISCORD_MESSAGE_LIMIT
      ? rest
      : `${rest.slice(0, DISCORD_MESSAGE_LIMIT - 1)}…`;

  if (chunks.length >= maxChunks) {
    const last = chunks[chunks.length - 1] ?? '';
    chunks[chunks.length - 1] = `${last.slice(0, DISCORD_MESSAGE_LIMIT - 1)}…`;
  } else {
    chunks.push(tail);
  }

  return chunks;
}

export function createDiscordClient(config: Config): DiscordClient {
  async function request<T>(
    path: string,
    init: { method?: string; body?: string } = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: init.method ?? 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(config.DISCORD_TIMEOUT_MS),
        headers: {
          authorization: `Bot ${config.DISCORD_BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: init.body,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RetryableError(`Discord request failed: ${message}`);
    }

    if (response.status >= 300 && response.status < 400) {
      throw new PermanentError(
        `Discord redirected with ${response.status}; redirects are not followed`,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let detail = text.replace(/\s+/g, ' ').trim().slice(0, 300);

      if (response.status === 429) {
        let retryAfterMs: number | undefined;
        try {
          const parsed = JSON.parse(text) as { retry_after?: number };
          if (typeof parsed.retry_after === 'number') {
            retryAfterMs = parsed.retry_after * 1000;
          }
        } catch {
          // Keep the generic message when the body is not JSON.
        }
        throw new RetryableError(
          `Discord rate limited${detail ? `: ${detail}` : ''}`,
          retryAfterMs,
        );
      }

      if (!detail) detail = 'no response body';
      const message = `Discord responded with ${response.status}: ${detail}`;
      if (PERMANENT_STATUS.has(response.status)) {
        throw new PermanentError(message);
      }
      throw new RetryableError(message);
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    async post(channelId, content) {
      const chunks = splitMessage(content, config.DISCORD_MAX_CHUNKS);
      if (chunks.length === 0) {
        throw new PermanentError('Discord message is empty');
      }

      let firstId = '';
      for (const chunk of chunks) {
        const message = await request<{ id: string }>(
          `/channels/${encodeURIComponent(channelId)}/messages`,
          {
            method: 'POST',
            body: JSON.stringify({
              content: chunk,
              allowed_mentions: { parse: [] },
            }),
          },
        );
        if (!firstId) firstId = message.id;
      }
      return firstId;
    },

    getBot() {
      return request<DiscordIdentity>('/users/@me');
    },

    getChannel(channelId) {
      return request<DiscordChannelInfo>(
        `/channels/${encodeURIComponent(channelId)}`,
      );
    },
  };
}
