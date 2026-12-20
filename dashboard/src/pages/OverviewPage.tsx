import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DeliveryTable } from '../components/DeliveryTable';
import { SetupChecklist } from '../components/SetupChecklist';
import { Banner, PageHead } from '../components/ui';
import { apiResult } from '../lib/api';
import type { DeliveryList, Stats } from '../lib/types';

export function OverviewPage() {
  const [params] = useSearchParams();
  const [stats, setStats] = useState<Stats | null>(null);
  const [recent, setRecent] = useState<DeliveryList | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      apiResult<Stats>('/stats'),
      apiResult<DeliveryList>('/deliveries?limit=8'),
    ]).then(([statsResult, recentResult]) => {
      if (cancelled) return;
      setStats('data' in statsResult ? statsResult.data : null);
      setRecent('data' in recentResult ? recentResult.data : null);
      setErrors(
        [statsResult, recentResult]
          .filter((result) => 'error' in result)
          .map((result) => ('error' in result ? result.error.message : '')),
      );
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const connected = params.get('connected');
  const oauthError = params.get('error');

  return (
    <>
      <PageHead
        title="Overview"
        description="Delivery health for the Gmail to Discord pipeline."
        actions={
          <>
            <Link className="button secondary" to="/activity">
              Open activity
            </Link>
            <Link className="button" to="/prompt">
              Edit prompt
            </Link>
          </>
        }
      />

      {errors.length > 0 ? (
        <Banner kind="error">The API is not reachable: {errors[0]}</Banner>
      ) : null}

      {connected ? (
        <Banner kind="ok">Connected {connected}. Initial sync queued.</Banner>
      ) : null}
      {oauthError ? (
        <Banner kind="error">
          Gmail connection failed ({oauthError.replace(/_/g, ' ')}).
        </Banner>
      ) : null}

      <SetupChecklist />

      {stats ? (
        <div className="grid">
          <Stat label="Messages" value={stats.messagesTotal} />
          <Stat label="Last 24h" value={stats.messagesLast24h} />
          <Stat label="Delivered" value={stats.delivered} />
          <Stat label="Pending" value={stats.pending} />
          <Stat label="Failed" value={stats.failed} />
          <Stat label="Skipped" value={stats.skipped} />
          <Stat
            label="AI calls today"
            value={
              stats.aiBudget.dailyCap > 0
                ? `${stats.aiBudget.usedToday}/${stats.aiBudget.dailyCap}`
                : stats.aiBudget.usedToday
            }
          />
        </div>
      ) : null}

      {stats ? (
        <div className="section">
          <div className="section-head">
            <h2>Queues</h2>
            <p>BullMQ job counts</p>
          </div>
          <dl className="meta">
            <dt>Delivery queue</dt>
            <dd>
              {stats.queues.delivery.waiting} waiting ·{' '}
              {stats.queues.delivery.active} active ·{' '}
              {stats.queues.delivery.delayed} delayed ·{' '}
              {stats.queues.delivery.failed} failed
            </dd>
            <dt>Sync queue</dt>
            <dd>
              {stats.queues.sync.waiting} waiting · {stats.queues.sync.active}{' '}
              active · {stats.queues.sync.delayed} delayed ·{' '}
              {stats.queues.sync.failed} failed
            </dd>
          </dl>
        </div>
      ) : null}

      <div className="section">
        <div className="section-head">
          <h2>Recent deliveries</h2>
          <p>
            <Link to="/activity">View all</Link>
          </p>
        </div>
        {recent ? <DeliveryTable deliveries={recent.deliveries} /> : null}
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
