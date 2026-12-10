import { BASE_PATH } from '@/lib/paths';
import { formatDate, shortId } from '@/lib/format';
import { StatusBadge, Empty } from '@/components/ui';
import type { DeliverySummary } from '@/lib/types';

export function DeliveryTable({
  deliveries,
}: {
  deliveries: DeliverySummary[];
}) {
  if (deliveries.length === 0) {
    return <Empty>No deliveries yet. New mail will appear here.</Empty>;
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Received</th>
            <th>Subject</th>
            <th>Mailbox</th>
            <th>Status</th>
            <th>AI</th>
            <th>Attempts</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {deliveries.map((delivery) => (
            <tr key={delivery.id}>
              <td className="muted small">{formatDate(delivery.received_at)}</td>
              <td>
                <div>{delivery.subject || '(no subject)'}</div>
                <div className="muted small">{delivery.sender}</div>
              </td>
              <td className="muted small">{delivery.mailbox_email}</td>
              <td>
                <StatusBadge status={delivery.status} />
                {delivery.failed_stage ? (
                  <div className="muted small">{delivery.failed_stage} stage</div>
                ) : null}
              </td>
              <td className="muted small">{delivery.ai_decision ?? '—'}</td>
              <td className="muted small">{delivery.attempts}</td>
              <td>
                <a href={`${BASE_PATH}/activity/${delivery.id}`}>
                  {shortId(delivery.id)}
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
