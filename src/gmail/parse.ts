import type { gmail_v1 } from 'googleapis';

export interface MessageMetadata {
  gmailMessageId: string;
  sender: string;
  subject: string;
  snippet: string;
  receivedAt: Date;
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

  const internalDate = Number(message.internalDate);
  return {
    gmailMessageId: message.id,
    sender: header('From'),
    subject: header('Subject'),
    snippet: message.snippet ?? '',
    receivedAt: Number.isFinite(internalDate)
      ? new Date(internalDate)
      : new Date(),
  };
}

export function collectHistoryMessageIds(
  page: gmail_v1.Schema$ListHistoryResponse,
): string[] {
  const ids = new Set<string>();
  for (const history of page.history ?? []) {
    for (const added of history.messagesAdded ?? []) {
      const id = added.message?.id;
      if (id) ids.add(id);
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
