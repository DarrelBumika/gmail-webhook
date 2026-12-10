import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DeliveryTable } from '../components/DeliveryTable';
import { Banner, PageHead } from '../components/ui';
import { apiResult } from '../lib/api';
import type { DeliveryList, DeliveryStatus } from '../lib/types';

const PAGE_SIZE = 25;
const statuses: Array<DeliveryStatus | 'all'> = [
  'all',
  'delivered',
  'pending',
  'failed',
  'skipped',
];

export function ActivityPage() {
  const [params] = useSearchParams();
  const statusParam = params.get('status');
  const status = statuses.includes(statusParam as DeliveryStatus)
    ? (statusParam as DeliveryStatus)
    : undefined;
  const offset = Math.max(0, Number(params.get('offset') ?? 0) || 0);

  const [data, setData] = useState<DeliveryList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (status) query.set('status', status);

    apiResult<DeliveryList>(`/deliveries?${query}`).then((result) => {
      if (cancelled) return;
      if ('data' in result) {
        setData(result.data);
        setError(null);
      } else {
        setData(null);
        setError(result.error.message);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [status, offset]);

  return (
    <>
      <PageHead
        title="Activity"
        description="Every stored message and its delivery outcome."
      />

      {data ? (
        <div className="filters">
          {statuses.map((value) => (
            <Link
              key={value}
              to={value === 'all' ? '/activity' : `/activity?status=${value}`}
              aria-current={(status ?? 'all') === value ? 'true' : undefined}
            >
              {value}
            </Link>
          ))}
        </div>
      ) : null}

      <div className="section">
        {data ? (
          <>
            <DeliveryTable deliveries={data.deliveries} />
            <div className="pagination">
              <span>
                {data.total === 0
                  ? '0 deliveries'
                  : `${offset + 1}–${Math.min(
                      offset + PAGE_SIZE,
                      data.total,
                    )} of ${data.total}`}
              </span>
              {offset > 0 ? (
                <Link to={pageHref(status, offset - PAGE_SIZE)}>Previous</Link>
              ) : null}
              {offset + PAGE_SIZE < data.total ? (
                <Link to={pageHref(status, offset + PAGE_SIZE)}>Next</Link>
              ) : null}
            </div>
          </>
        ) : (
          <Banner kind="error">{error ?? 'Loading deliveries…'}</Banner>
        )}
      </div>
    </>
  );
}

function pageHref(status: DeliveryStatus | undefined, offset: number): string {
  const query = new URLSearchParams({ offset: String(Math.max(0, offset)) });
  if (status) query.set('status', status);
  return `/activity?${query}`;
}
