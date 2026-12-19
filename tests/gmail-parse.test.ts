import { describe, expect, it } from 'vitest';
import {
  collectHistoryMessageIds,
  extractMessage,
  extractMessageMetadata,
  htmlToText,
  isGmailInvalidGrant,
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
      isBulk: false,
    });
  });

  it('flags bulk mail from List-Unsubscribe and Precedence headers', () => {
    const headers = (extra: Array<{ name: string; value: string }>) => ({
      id: 'msg-2',
      payload: {
        headers: [{ name: 'From', value: 'news@example.com' }, ...extra],
      },
    });

    expect(
      extractMessageMetadata(
        headers([{ name: 'List-Unsubscribe', value: '<mailto:u@example.com>' }]),
      ).isBulk,
    ).toBe(true);
    expect(
      extractMessageMetadata(headers([{ name: 'Precedence', value: 'bulk' }]))
        .isBulk,
    ).toBe(true);
    expect(
      extractMessageMetadata(headers([{ name: 'Precedence', value: 'list' }]))
        .isBulk,
    ).toBe(true);
    expect(
      extractMessageMetadata(headers([{ name: 'Precedence', value: 'junk' }]))
        .isBulk,
    ).toBe(true);
    expect(
      extractMessageMetadata(headers([{ name: 'Precedence', value: 'first-class' }]))
        .isBulk,
    ).toBe(false);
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

describe('isGmailInvalidGrant', () => {
  it('detects revoked or expired refresh tokens', () => {
    expect(
      isGmailInvalidGrant({
        response: { data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } },
      }),
    ).toBe(true);
    expect(isGmailInvalidGrant({ code: 'invalid_grant' })).toBe(true);
    expect(
      isGmailInvalidGrant({ message: 'invalid_grant: Token has been expired or revoked.' }),
    ).toBe(true);
    expect(
      isGmailInvalidGrant({ response: { data: { error: 'invalid_client' } } }),
    ).toBe(false);
    expect(isGmailInvalidGrant({ code: 500 })).toBe(false);
    expect(isGmailInvalidGrant(null)).toBe(false);
  });
});

const encode = (value: string) => Buffer.from(value, 'utf8').toString('base64url');

function textPart(mimeType: string, value: string) {
  return { mimeType, body: { data: encode(value) } };
}

describe('extractMessage', () => {
  it('prefers text/plain over text/html in multipart/alternative', () => {
    const message = extractMessage(
      {
        id: 'msg-1',
        snippet: 'snippet',
        internalDate: '1700000000000',
        payload: {
          mimeType: 'multipart/alternative',
          headers: [{ name: 'From', value: 'Alice <alice@example.com>' }],
          parts: [
            textPart('text/plain', 'Hello\r\nworld'),
            textPart('text/html', '<p>Hello <b>world</b></p>'),
          ],
        },
      },
      1000,
    );

    expect(message.bodyText).toBe('Hello\nworld');
    expect(message.bodyTruncated).toBe(false);
    expect(message.sender).toBe('Alice <alice@example.com>');
    expect(message.receivedAt).toEqual(new Date(1700000000000));
  });

  it('derives text from an HTML-only body', () => {
    const html = [
      '<html><head><style>p{color:red}</style></head><body>',
      '<p>Invoice&nbsp;#4471</p>',
      '<ul><li>Total: &#36;1,240.00</li><li>Due: 2026-12-15</li></ul>',
      '<script>alert(1)</script>',
      '</body></html>',
    ].join('');

    const { bodyText } = extractMessage(
      {
        id: 'msg-2',
        payload: { mimeType: 'text/html', body: { data: encode(html) } },
      },
      1000,
    );

    expect(bodyText).toContain('Invoice #4471');
    expect(bodyText).toContain('- Total: $1,240.00');
    expect(bodyText).not.toContain('alert');
    expect(bodyText).not.toContain('color:red');
  });

  it('ignores attachments and never decodes binary parts', () => {
    const message = extractMessage(
      {
        id: 'msg-3',
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            textPart('text/plain', 'Body text'),
            {
              mimeType: 'application/pdf',
              filename: 'invoice.pdf',
              body: { attachmentId: 'att-1', size: 1024 },
            },
            {
              mimeType: 'multipart/alternative',
              parts: [textPart('text/html', '<p>inner</p>')],
            },
          ],
        },
      },
      1000,
    );

    expect(message.bodyText).toBe('Body text');
  });

  it('falls back to a forwarded body only when the outer message has none', () => {
    const forwarded = {
      mimeType: 'message/rfc822',
      parts: [textPart('text/plain', 'Forwarded content')],
    };

    const covering = extractMessage(
      {
        id: 'msg-4',
        payload: { mimeType: 'multipart/mixed', parts: [textPart('text/plain', 'See below'), forwarded] },
      },
      1000,
    );
    expect(covering.bodyText).toBe('See below');

    const empty = extractMessage(
      {
        id: 'msg-5',
        payload: { mimeType: 'multipart/mixed', parts: [forwarded] },
      },
      1000,
    );
    expect(empty.bodyText).toBe('Forwarded content');
  });

  it('returns an empty body when Gmail omits the part data', () => {
    const message = extractMessage(
      {
        id: 'msg-6',
        payload: { mimeType: 'multipart/mixed', parts: [{ mimeType: 'text/plain', body: {} }] },
      },
      1000,
    );

    expect(message.bodyText).toBe('');
    expect(message.bodyTruncated).toBe(false);
  });

  it('decodes UTF-8 bodies', () => {
    const { bodyText } = extractMessage(
      {
        id: 'msg-7',
        payload: { mimeType: 'text/plain', body: { data: encode('Grüße — 你好') } },
      },
      1000,
    );

    expect(bodyText).toBe('Grüße — 你好');
  });

  it('truncates past the cap without splitting code points', () => {
    const atLimit = extractMessage(
      { id: 'msg-8', payload: textPart('text/plain', 'abcde') },
      5,
    );
    expect(atLimit.bodyText).toBe('abcde');
    expect(atLimit.bodyTruncated).toBe(false);

    const overLimit = extractMessage(
      { id: 'msg-9', payload: textPart('text/plain', 'abcd😀ef') },
      5,
    );
    expect(overLimit.bodyText).toBe('abcd😀');
    expect(overLimit.bodyTruncated).toBe(true);
  });
});

describe('htmlToText', () => {
  it('turns block markup into newlines and decodes entities', () => {
    expect(htmlToText('<p>a&amp;b</p><p>c&#x41;</p>')).toBe('a&b\ncA');
  });
});
