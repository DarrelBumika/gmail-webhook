import { apiResult } from '@/lib/api';
import { BASE_PATH } from '@/lib/paths';
import type { DeliveryList, DeliveryStatus } from '@/lib/types';
import { Banner, PageHead } from '@/components/ui';
import { DeliveryTable } from '@/components/delivery-table';

const PAGE_SIZE = 25;
const statuses: Array<DeliveryStatus | 'all'> = [
  'all',
  'delivered',
  'pending',
  'failed',
  'skipped',
];

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>;
}) {
  const params = await searchParams;
  const status = statuses.includes(params.status as DeliveryStatus)
    ? (params.status as DeliveryStatus)
    : undefined;
  const offset = Math.max(0, Number(params.offset ?? 0) || 0);

  const query = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  if (status) query.set('status', status);

  const result = await apiResult<DeliveryList>(`/deliveries?${query}`);
  const data = 'data' in result ? result.data : null;

  const filterHref = (value: DeliveryStatus | 'all') => {
    const next = new URLSearchParams();
    if (value !== 'all') next.set('status', value);
    const suffix = next.toString();
    return `${BASE_PATH}/activity${suffix ? `?${suffix}` : ''}`;
  };

  const pageHref = (nextOffset: number) => {
    const next = new URLSearchParams(query);
    next.set('offset', String(Math.max(0, nextOffset)));
    return `${BASE_PATH}/activity?${next}`;
  };

  return (
    <>
      <PageHead
        title="Activity"
        description="Every stored message and its delivery outcome."
      />

      {data ? (
        <div className="filters">
          {statuses.map((value) => (
            <a
              key={value}
              href={filterHref(value)}
              aria-current={(status ?? 'all') === value ? 'true' : undefined}
            >
              {value}
            </a>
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
                <a href={pageHref(offset - PAGE_SIZE)}>Previous</a>
              ) : null}
              {offset + PAGE_SIZE < data.total ? (
                <a href={pageHref(offset + PAGE_SIZE)}>Next</a>
              ) : null}
            </div>
          </>
        ) : (
          <Banner kind="error">
            {'error' in result ? result.error : 'Could not load deliveries.'}
          </Banner>
        )}
      </div>
    </>
  );
}
