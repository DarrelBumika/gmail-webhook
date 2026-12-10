import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { BASE_PATH } from '@/lib/paths';
import { formatDate } from '@/lib/format';
import type { DeliveryDetail } from '@/lib/types';
import { Banner, Empty, PageHead, StatusBadge } from '@/components/ui';

export default async function DeliveryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ retried?: string; error?: string }>;
}) {
  const { id } = await params;
  const flash = await searchParams;

  let delivery: DeliveryDetail;
  try {
    const response = await api<{ delivery: DeliveryDetail }>(
      `/deliveries/${encodeURIComponent(id)}`,
    );
    delivery = response.delivery;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const canRetry =
    delivery.status === 'pending' || delivery.status === 'failed';

  return (
    <>
      <PageHead
        title={delivery.subject || '(no subject)'}
        description={`${delivery.sender} · ${delivery.mailbox_email}`}
        actions={
          <>
            <a className="button secondary" href={`${BASE_PATH}/activity`}>
              Back to activity
            </a>
            {canRetry ? (
              <form
                className="inline-form"
                action={`${BASE_PATH}/api/actions/retry`}
                method="post"
              >
                <input type="hidden" name="id" value={delivery.id} />
                <button className="button" type="submit">
                  Retry delivery
                </button>
              </form>
            ) : null}
          </>
        }
      />

      {flash.retried ? (
        <Banner kind="ok">Retry queued. Refresh to see the result.</Banner>
      ) : null}
      {flash.error ? <Banner kind="error">{flash.error}</Banner> : null}

      <div className="section">
        <div className="section-head">
          <h2>Delivery</h2>
          <StatusBadge status={delivery.status} />
        </div>
        <dl className="meta">
          <dt>Delivery ID</dt>
          <dd>
            <code>{delivery.id}</code>
          </dd>
          <dt>Received</dt>
          <dd>{formatDate(delivery.received_at)}</dd>
          <dt>Gmail message</dt>
          <dd>
            <code>{delivery.gmail_message_id}</code>
          </dd>
          <dt>Attempts</dt>
          <dd>{delivery.attempts}</dd>
          <dt>Failed stage</dt>
          <dd>{delivery.failed_stage ?? '—'}</dd>
          <dt>Discord message</dt>
          <dd>
            {delivery.discord_message_id ? (
              <code>{delivery.discord_message_id}</code>
            ) : (
              '—'
            )}
          </dd>
          <dt>Last error</dt>
          <dd className={delivery.last_error ? 'error-text' : 'muted'}>
            {delivery.last_error ?? '—'}
          </dd>
        </dl>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>AI decision</h2>
          <p>
            {delivery.ai_model ?? 'unknown model'}
            {delivery.prompt_version
              ? ` · prompt v${delivery.prompt_version}`
              : ''}
          </p>
        </div>
        <dl className="meta">
          <dt>Decision</dt>
          <dd>{delivery.ai_decision ?? '—'}</dd>
          <dt>Reason</dt>
          <dd>{delivery.ai_reason ?? '—'}</dd>
        </dl>
        <div style={{ marginTop: 14 }}>
          <div className="stat-label">Generated message</div>
          {delivery.ai_output ? (
            <pre className="body">{delivery.ai_output}</pre>
          ) : (
            <Empty>No message was generated.</Empty>
          )}
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Email body</h2>
          {delivery.body_truncated ? (
            <p>Truncated at MESSAGE_BODY_MAX_CHARS</p>
          ) : null}
        </div>
        <pre className="body">{delivery.body_text || delivery.snippet}</pre>
      </div>
    </>
  );
}
