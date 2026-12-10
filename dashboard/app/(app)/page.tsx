import { apiResult } from '@/lib/api';
import type { DeliveryList, Stats } from '@/lib/types';
import { Banner, PageHead } from '@/components/ui';
import { DeliveryTable } from '@/components/delivery-table';
import { BASE_PATH } from '@/lib/paths';

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; error?: string }>;
}) {
  const flash = await searchParams;
  const [statsResult, recentResult] = await Promise.all([
    apiResult<Stats>('/stats'),
    apiResult<DeliveryList>('/deliveries?limit=8'),
  ]);

  const stats = 'data' in statsResult ? statsResult.data : null;
  const recent = 'data' in recentResult ? recentResult.data : null;
  const errors = [statsResult, recentResult]
    .filter((result) => 'error' in result)
    .map((result) => ('error' in result ? result.error : ''));

  return (
    <>
      <PageHead
        title="Overview"
        description="Delivery health for the Gmail to Discord pipeline."
        actions={
          <>
            <a className="button secondary" href={`${BASE_PATH}/activity`}>
              Open activity
            </a>
            <a className="button" href={`${BASE_PATH}/prompt`}>
              Edit prompt
            </a>
          </>
        }
      />

      {errors.length > 0 ? (
        <Banner kind="error">
          The API is not reachable: {errors[0]}
        </Banner>
      ) : null}

      {flash.connected ? (
        <Banner kind="ok">Connected {flash.connected}. Initial sync queued.</Banner>
      ) : null}
      {flash.error ? (
        <Banner kind="error">
          Gmail connection failed ({flash.error.replace(/_/g, ' ')}).
        </Banner>
      ) : null}

      {stats ? (
        <div className="grid">
          <Stat label="Messages" value={stats.messagesTotal} />
          <Stat label="Last 24h" value={stats.messagesLast24h} />
          <Stat label="Delivered" value={stats.delivered} />
          <Stat label="Pending" value={stats.pending} />
          <Stat label="Failed" value={stats.failed} />
          <Stat label="Skipped" value={stats.skipped} />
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
            <a href={`${BASE_PATH}/activity`}>View all</a>
          </p>
        </div>
        {recent ? <DeliveryTable deliveries={recent.deliveries} /> : null}
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
