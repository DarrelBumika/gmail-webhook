import type { ReactNode } from 'react';

export function Banner({
  kind,
  children,
}: {
  kind: 'ok' | 'error';
  children: ReactNode;
}) {
  return (
    <div className={`banner ${kind}`} role="status">
      {children}
    </div>
  );
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const value = status ?? 'unknown';
  return <span className={`badge ${value}`}>{value}</span>;
}

export function PageHead({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
