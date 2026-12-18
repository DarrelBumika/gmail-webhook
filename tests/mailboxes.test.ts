import { describe, expect, it, vi } from 'vitest';
import { getMailboxByEmail } from '../src/services/mailboxes';
import type { Db } from '../src/db';

const row = {
  id: 'mailbox-1',
  owner_id: 'owner-1',
  email: 'User@Example.com',
};

describe('getMailboxByEmail', () => {
  it('matches the email case-insensitively', async () => {
    const query = vi.fn(
      async (_text: string, _params?: unknown[]) => ({
        rows: [row],
        rowCount: 1,
      }),
    );
    const db = { query } as unknown as Db;

    const mailbox = await getMailboxByEmail(db, 'owner-1', 'user@example.com');

    expect(mailbox?.id).toBe('mailbox-1');
    expect(query.mock.calls[0][0]).toContain('lower(email) = lower($2)');
    expect(query.mock.calls[0][1]).toEqual(['owner-1', 'user@example.com']);
  });

  it('returns null when no row matches', async () => {
    const query = vi.fn(
      async (_text: string, _params?: unknown[]) => ({
        rows: [],
        rowCount: 0,
      }),
    );
    const db = { query } as unknown as Db;

    const mailbox = await getMailboxByEmail(db, 'owner-1', 'other@example.com');

    expect(mailbox).toBeNull();
  });
});
