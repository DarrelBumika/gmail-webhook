import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';

const links = [
  { to: '/', label: 'Overview', end: true },
  { to: '/activity', label: 'Activity' },
  { to: '/mailboxes', label: 'Mailboxes' },
  { to: '/prompt', label: 'Prompt' },
  { to: '/settings', label: 'Settings' },
  { to: '/discord', label: 'Discord' },
];

export function Sidebar() {
  const { logout } = useAuth();
  const navigate = useNavigate();

  async function signOut() {
    await logout();
    navigate('/login', { replace: true });
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <strong>Gmail → Discord</strong>
        <span>AI notification bridge</span>
      </div>

      <nav className="nav" aria-label="Dashboard">
        {links.map((link) => (
          <NavLink
            key={link.to}
            to={link.to}
            end={link.end}
            className={({ isActive }) => (isActive ? 'active' : undefined)}
          >
            {link.label}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-footer">
        <button className="button secondary" type="button" onClick={signOut}>
          Sign out
        </button>
      </div>
    </aside>
  );
}
