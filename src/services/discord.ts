import { UnrecoverableError } from 'bullmq';
import type { Db } from '../db';
import type { Logger } from '../logger';

const DISCORD_API = 'https://discord.com/api/v10';
const USER_AGENT =
  'DiscordBot (https://github.com/DarrelBumika/gmail-webhook, 1.0)';
const SUPPRESS_EMBEDS = 1 << 2;

export interface DiscordDeps {
  db: Db;
  logger: Logger;
  botToken: string;
  channelId: string;
  includeSnippet: boolean;
  timeoutMs: number;
}

export interface DiscordMessageInput {
  email: string;
  sender: string;
  subject: string;
  snippet: string;
}

interface MessageContext extends DiscordMessageInput {
  received_at: Date;
}

/**
 * Builds the plain-text Discord message. Sender, subject and snippet come from
 * arbitrary email, so they are flattened to one line, truncated, and have
 * Markdown escaped. Mentions and link embeds are disabled in the request.
 */
export function formatDiscordMessage(
  input: DiscordMessageInput,
  includeSnippet: boolean,
): string {
  const lines = [
    `📧 **New email** to ${clean(input.email, 100)}`,
    `**From:** ${clean(input.sender, 200) || '(unknown sender)'}`,
    `**Subject:** ${clean(input.subject, 250) || '(no subject)'}`,
  ];
  const snippet = includeSnippet ? clean(input.snippet, 300) : '';
  if (snippet) lines.push(`> ${snippet}`);
  return lines.join('\n').slice(0, 2000);
}

function clean(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  const cut = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return cut.replace(/([\\*_~`|>[\]<])/g, '\\$1');
}

export async function sendDiscordNotification(
  deps: DiscordDeps,
  messageId: string,
): Promise<void> {
  const { rows } = await deps.db.query<MessageContext>(
    `select mb.email, m.sender, m.subject, m.snippet, m.received_at
       from messages m
       join mailboxes mb on mb.id = m.mailbox_id
      where m.id = $1`,
    [messageId],
  );
  const message = rows[0];
  if (!message) {
    deps.logger.warn({ messageId }, 'message gone; skipping discord notification');
    return;
  }

  const response = await fetch(
    `${DISCORD_API}/channels/${deps.channelId}/messages`,
    {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs),
      headers: {
        authorization: `Bot ${deps.botToken}`,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        content: formatDiscordMessage(message, deps.includeSnippet),
        allowed_mentions: { parse: [] },
        flags: SUPPRESS_EMBEDS,
      }),
    },
  );

  if (response.ok) {
    deps.logger.info({ messageId }, 'discord notification sent');
    return;
  }

  const detail = (await response.text().catch(() => '')).slice(0, 300);
  const error = new Error(
    `discord responded with ${response.status}${detail ? `: ${detail}` : ''}`,
  );

  // Bad token, missing channel, or missing permission will not fix themselves.
  if ([400, 401, 403, 404].includes(response.status)) {
    throw new UnrecoverableError(error.message);
  }
  // 429 and 5xx: let BullMQ retry with backoff.
  throw error;
}
