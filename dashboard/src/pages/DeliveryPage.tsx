import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Banner, Empty, PageHead, StatusBadge } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import type { DeliveryDetail } from '../lib/types';

export function DeliveryPage() {
  const { id = '' } = useParams();
  const [delivery, setDelivery] = useState<DeliveryDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api<{ delivery: DeliveryDetail }>(
        `/deliveries/${encodeURIComponent(id)}`,
      );
      setDelivery(response.delivery);
      setMissing(false);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) {
        setMissing(true);
        return;
      }
      setError(caught instanceof Error ? caught.message : 'Load failed');
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function retry() {
    setRetrying(true);
    setFlash(null);
    try {
      await api(`/deliveries/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
      });
      setFlash('Retry queued. Refresh to see the result.');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Retry failed');
    } finally {
      setRetrying(false);
    }
  }

  if (missing) {
    return (
      <>
        <PageHead title="Delivery not found" />
        <Banner kind="error">That delivery does not exist.</Banner>
        <p>
          <Link to="/activity">Back to activity</Link>
        </p>
      </>
    );
  }

  if (!delivery) {
    return (
      <>
        <PageHead title="Delivery" />
        {error ? <Banner kind="error">{error}</Banner> : <Empty>Loading…</Empty>}
      </>
    );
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
            <Link className="button secondary" to="/activity">
              Back to activity
            </Link>
            {canRetry ? (
              <button className="button" onClick={retry} disabled={retrying}>
                {retrying ? 'Queueing…' : 'Retry delivery'}
              </button>
            ) : null}
          </>
        }
      />

      {flash ? <Banner kind="ok">{flash}</Banner> : null}
      {error ? <Banner kind="error">{error}</Banner> : null}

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
        <div className="generated">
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
