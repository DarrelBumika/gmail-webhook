'use client';

import { usePathname } from 'next/navigation';
import { BASE_PATH } from '@/lib/paths';

const links = [
  { href: '/', label: 'Overview' },
  { href: '/activity', label: 'Activity' },
  { href: '/mailboxes', label: 'Mailboxes' },
  { href: '/prompt', label: 'Prompt' },
  { href: '/discord', label: 'Discord' },
];

export function Sidebar() {
  const pathname = usePathname() ?? '/';
  const relative = pathname.startsWith(BASE_PATH)
    ? pathname.slice(BASE_PATH.length) || '/'
    : pathname;

  const isCurrent = (href: string) =>
    href === '/' ? relative === '/' : relative.startsWith(href);

  return (
    <aside className="sidebar">
      <div className="brand">
        <strong>Gmail → Discord</strong>
        <span>AI notification bridge</span>
      </div>

      <nav className="nav" aria-label="Dashboard">
        {links.map((link) => (
          <a
            key={link.href}
            href={`${BASE_PATH}${link.href}`}
            aria-current={isCurrent(link.href) ? 'page' : undefined}
          >
            {link.label}
          </a>
        ))}
      </nav>

      <div className="sidebar-footer">
        <form action={`${BASE_PATH}/api/logout`} method="post">
          <button className="button secondary" type="submit">
            Sign out
          </button>
        </form>
      </div>
    </aside>
  );
}
