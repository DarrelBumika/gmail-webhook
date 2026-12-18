import { useCallback, useEffect, useState } from 'react';
import { Banner, Empty, PageHead } from '../components/ui';
import { api, apiResult } from '../lib/api';
import { formatDate } from '../lib/format';
import type { MailboxList } from '../lib/types';

export function MailboxesPage() {
  const [mailboxes, setMailboxes] = useState<MailboxList['mailboxes'] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await apiResult<MailboxList>('/mailboxes');
    if ('data' in result) {
      setMailboxes(result.data.mailboxes);
      setError(null);
    } else {
      setMailboxes(null);
      setError(result.error.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function resync(id: string) {
    setBusy(id);
    setFlash(null);
    try {
      await api(`/mailboxes/${encodeURIComponent(id)}/resync`, {
        method: 'POST',
      });
      setFlash('Resync queued.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Resync failed');
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(id: string) {
    setBusy(id);
    setFlash(null);
    try {
      await api(`/mailboxes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setFlash('Mailbox disconnected.');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Disconnect failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHead
        title="Mailboxes"
        description="Gmail accounts feeding the pipeline. One owner, any number of inboxes."
        actions={
          <a className="button" href="/auth/google">
            Connect Gmail
          </a>
        }
      />

      {flash ? <Banner kind="ok">{flash}</Banner> : null}
      {error ? <Banner kind="error">{error}</Banner> : null}
      {mailboxes?.some((mailbox) => mailbox.reconnectRequired) ? (
        <Banner kind="error">
          One or more mailboxes lost Gmail access. Use “Connect Gmail” to grant
          access again.
        </Banner>
      ) : null}

      <div className="section">
        {mailboxes ? (
          mailboxes.length === 0 ? (
            <Empty>
              No mailboxes yet. Use “Connect Gmail” to grant read access.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Status</th>
                    <th>Watch expires</th>
                    <th>Last sync</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {mailboxes.map((mailbox) => (
                    <tr key={mailbox.id}>
                      <td>{mailbox.email}</td>
                      <td className="muted small">
                        {mailbox.reconnectRequired ? (
                          <div>
                            <strong>reconnect required</strong>
                            {mailbox.reconnectReason ? (
                              <div>{mailbox.reconnectReason}</div>
                            ) : null}
                          </div>
                        ) : (
                          mailbox.status
                        )}
                      </td>
                      <td className="muted small">
                        {formatDate(mailbox.watchExpiresAt)}
                      </td>
                      <td className="muted small">
                        {formatDate(mailbox.lastSyncedAt)}
                      </td>
                      <td>
                        <div className="actions">
                          <button
                            className="button secondary"
                            onClick={() => resync(mailbox.id)}
                            disabled={busy === mailbox.id}
                          >
                            Resync
                          </button>
                          <button
                            className="button danger"
                            onClick={() => disconnect(mailbox.id)}
                            disabled={busy === mailbox.id}
                          >
                            Disconnect
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : error ? null : (
          <Empty>Loading…</Empty>
        )}
      </div>

      <p className="muted small">
        The OAuth callback returns to this dashboard through DASHBOARD_URL, then
        the initial sync starts automatically.
      </p>
    </>
  );
}
