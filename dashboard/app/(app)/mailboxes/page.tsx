import { apiResult } from '@/lib/api';
import { BASE_PATH } from '@/lib/paths';
import { formatDate } from '@/lib/format';
import type { MailboxList } from '@/lib/types';
import { Banner, Empty, PageHead } from '@/components/ui';

export default async function MailboxesPage({
  searchParams,
}: {
  searchParams: Promise<{
    queued?: string;
    disconnected?: string;
    error?: string;
  }>;
}) {
  const flash = await searchParams;
  const result = await apiResult<MailboxList>('/mailboxes');
  const mailboxes = 'data' in result ? result.data.mailboxes : null;

  return (
    <>
      <PageHead
        title="Mailboxes"
        description="Gmail accounts feeding the pipeline. One owner, any number of inboxes."
        actions={
          <a className="button" href={`${BASE_PATH}/api/connect`}>
            Connect Gmail
          </a>
        }
      />

      {flash.queued ? <Banner kind="ok">Resync queued.</Banner> : null}
      {flash.disconnected ? (
        <Banner kind="ok">Mailbox disconnected.</Banner>
      ) : null}
      {flash.error ? <Banner kind="error">{flash.error}</Banner> : null}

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
                      <td className="muted small">{mailbox.status}</td>
                      <td className="muted small">
                        {formatDate(mailbox.watchExpiresAt)}
                      </td>
                      <td className="muted small">
                        {formatDate(mailbox.lastSyncedAt)}
                      </td>
                      <td>
                        <div className="actions">
                          <form
                            className="inline-form"
                            action={`${BASE_PATH}/api/actions/resync`}
                            method="post"
                          >
                            <input
                              type="hidden"
                              name="id"
                              value={mailbox.id}
                            />
                            <button
                              className="button secondary"
                              type="submit"
                            >
                              Resync
                            </button>
                          </form>
                          <form
                            className="inline-form"
                            action={`${BASE_PATH}/api/actions/disconnect`}
                            method="post"
                          >
                            <input
                              type="hidden"
                              name="id"
                              value={mailbox.id}
                            />
                            <button className="button danger" type="submit">
                              Disconnect
                            </button>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <Banner kind="error">
            {'error' in result ? result.error : 'Could not load mailboxes.'}
          </Banner>
        )}
      </div>

      <p className="muted small">
        The OAuth callback returns to this dashboard through DASHBOARD_URL, then
        the initial sync starts automatically.
      </p>
    </>
  );
}
