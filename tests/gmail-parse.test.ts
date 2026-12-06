import { describe, expect, it } from 'vitest';
import {
  collectHistoryMessageIds,
  extractMessageMetadata,
  isGmailNotFound,
} from '../src/gmail/parse';

describe('extractMessageMetadata', () => {
  it('reads case-insensitive headers and internal date', () => {
    const metadata = extractMessageMetadata({
      id: 'msg-1',
      snippet: 'hello there',
      internalDate: '1700000000000',
      payload: {
        headers: [
          { name: 'from', value: 'Alice <alice@example.com>' },
          { name: 'Subject', value: 'Hi' },
        ],
      },
    });

    expect(metadata).toEqual({
      gmailMessageId: 'msg-1',
      sender: 'Alice <alice@example.com>',
      subject: 'Hi',
      snippet: 'hello there',
      receivedAt: new Date(1700000000000),
    });
  });

  it('throws when the message id is missing', () => {
    expect(() => extractMessageMetadata({})).toThrow(/missing an id/);
  });
});

describe('collectHistoryMessageIds', () => {
  it('collects and deduplicates message ids', () => {
    const ids = collectHistoryMessageIds({
      history: [
        {
          messagesAdded: [
            { message: { id: 'a' } },
            { message: { id: 'b' } },
          ],
        },
        {
          messagesAdded: [{ message: { id: 'a' } }, { message: {} }],
        },
      ],
    });
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('isGmailNotFound', () => {
  it('detects the common 404 shapes', () => {
    expect(isGmailNotFound({ code: 404 })).toBe(true);
    expect(isGmailNotFound({ response: { status: 404 } })).toBe(true);
    expect(isGmailNotFound({ code: 500 })).toBe(false);
    expect(isGmailNotFound(null)).toBe(false);
  });
});
