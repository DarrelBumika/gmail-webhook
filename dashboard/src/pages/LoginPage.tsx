import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ApiError } from '../lib/api';

export function LoginPage() {
  const { authenticated, login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (authenticated) {
    return <Navigate to="/" replace />;
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');

    setPending(true);
    setError(null);
    try {
      await login(password);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 429) {
        setError('Too many attempts. Try again in a few minutes.');
      } else if (caught instanceof ApiError && caught.status === 401) {
        setError('That password is not correct.');
      } else {
        setError(caught instanceof Error ? caught.message : 'Sign-in failed.');
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="login-shell">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="brand">
          <strong>Gmail → Discord</strong>
          <span>Sign in to the dashboard</span>
        </div>

        {error ? (
          <div className="banner error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
          />
        </div>

        <button className="button" type="submit" disabled={pending}>
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
