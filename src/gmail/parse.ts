import type { gmail_v1 } from 'googleapis';

export interface MessageMetadata {
  gmailMessageId: string;
  sender: string;
  subject: string;
  snippet: string;
  receivedAt: Date;
  isBulk: boolean;
}

export interface MessageContent extends MessageMetadata {
  bodyText: string;
  bodyTruncated: boolean;
}

export function extractMessageMetadata(
  message: gmail_v1.Schema$Message,
): MessageMetadata {
  if (!message.id) throw new Error('Gmail message is missing an id');

  const headers = message.payload?.headers ?? [];
  const header = (name: string): string => {
    const found = headers.find(
      (entry) => entry.name?.toLowerCase() === name.toLowerCase(),
    );
    return found?.value ?? '';
  };

  const precedence = header('Precedence').trim().toLowerCase();
  const internalDate = Number(message.internalDate);
  return {
    gmailMessageId: message.id,
    sender: header('From'),
    subject: header('Subject'),
    snippet: message.snippet ?? '',
    receivedAt: Number.isFinite(internalDate)
      ? new Date(internalDate)
      : new Date(),
    isBulk:
      header('List-Unsubscribe').trim().length > 0 ||
      precedence === 'bulk' ||
      precedence === 'list' ||
      precedence === 'junk',
  };
}

/**
 * Metadata plus the readable body. Attachments are never fetched or decoded:
 * Gmail's `full` format returns their ids, not their bytes, and the walk skips
 * anything with a filename or a non-text media type.
 */
export function extractMessage(
  message: gmail_v1.Schema$Message,
  maxChars: number,
): MessageContent {
  const metadata = extractMessageMetadata(message);
  const parts = collectBodyParts(message.payload);
  const raw = parts.text ?? (parts.html === null ? '' : htmlToText(parts.html));
  const body = truncateBody(normalizeText(raw), maxChars);

  return {
    ...metadata,
    bodyText: body.text,
    bodyTruncated: body.truncated,
  };
}

interface BodyParts {
  text: string | null;
  html: string | null;
}

function collectBodyParts(
  payload: gmail_v1.Schema$MessagePart | undefined,
): BodyParts {
  const parts: BodyParts = { text: null, html: null };
  // Forwarded message/rfc822 parts are only inspected when the outer message
  // carries no body, so a forwarded email never wins over the covering note.
  walkParts(payload, parts, false);
  if (parts.text === null && parts.html === null) {
    walkParts(payload, parts, true);
  }
  return parts;
}

function walkParts(
  part: gmail_v1.Schema$MessagePart | undefined,
  out: BodyParts,
  allowForwarded: boolean,
): void {
  if (!part) return;

  const type = (part.mimeType ?? '').toLowerCase();
  if (type === 'message/rfc822' && !allowForwarded) return;

  const isAttachment = Boolean(part.filename) || isBinaryType(type);
  if (!isAttachment) {
    if (type === 'text/plain' && out.text === null) {
      out.text = decodeBase64Url(part.body?.data);
    } else if (type === 'text/html' && out.html === null) {
      out.html = decodeBase64Url(part.body?.data);
    }
  }

  for (const child of part.parts ?? []) {
    walkParts(child, out, allowForwarded);
  }
}

function isBinaryType(type: string): boolean {
  return (
    type.startsWith('image/') ||
    type.startsWith('audio/') ||
    type.startsWith('video/') ||
    type.startsWith('application/')
  );
}

function decodeBase64Url(data: string | null | undefined): string | null {
  // Only part.body.data is decoded. Attachments expose attachmentId instead,
  // which is an opaque id and never passed here.
  if (!data) return null;
  try {
    const decoded = Buffer.from(data, 'base64url').toString('utf8');
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
};

/**
 * Minimal HTML to text: enough for HTML-only emails, no dependency. Unknown
 * markup degrades to visible text rather than being dropped.
 */
export function htmlToText(html: string): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const withBreaks = withoutNoise
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n');

  const stripped = withBreaks.replace(/<[^>]+>/g, ' ');
  return decodeEntities(stripped)
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) =>
      codePoint(Number.parseInt(hex, 16), match),
    )
    .replace(/&#(\d+);/g, (match, dec: string) =>
      codePoint(Number.parseInt(dec, 10), match),
    )
    .replace(/&([a-z]+);/gi, (match, name: string) =>
      NAMED_ENTITIES[name.toLowerCase()] ?? match,
    );
}

function codePoint(value: number, fallback: string): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(value);
  } catch {
    return fallback;
  }
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncateBody(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  // Array.from iterates code points, so a cut never splits a surrogate pair.
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, truncated: false };
  return { text: chars.slice(0, maxChars).join(''), truncated: true };
}

export function collectHistoryMessageIds(
  page: gmail_v1.Schema$ListHistoryResponse,
): string[] {
  const ids = new Set<string>();
  for (const history of page.history ?? []) {
    for (const added of history.messagesAdded ?? []) {
      const message = added.message?.id;
      if (message) ids.add(message);
    }
  }
  return [...ids];
}

export function isGmailNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };
  return (
    candidate.code === 404 ||
    candidate.status === 404 ||
    candidate.response?.status === 404
  );
}

/**
 * A revoked or expired refresh token. Google reports it as a 400 whose body has
 * `error: 'invalid_grant'`; gaxios surfaces the same text in the message.
 */
export function isGmailInvalidGrant(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    response?: { data?: { error?: unknown } };
  };
  if (candidate.response?.data?.error === 'invalid_grant') return true;
  return (
    candidate.code === 'invalid_grant' ||
    (typeof candidate.message === 'string' &&
      candidate.message.includes('invalid_grant'))
  );
}
