import { redirect } from 'next/navigation';
import { isAuthenticated } from '@/lib/auth';
import { BASE_PATH } from '@/lib/paths';

const messages: Record<string, string> = {
  invalid: 'That password is not correct.',
  throttled: 'Too many attempts. Try again in a few minutes.',
  not_configured:
    'DASHBOARD_PASSWORD is not set on the dashboard service. Add it to the environment and restart.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  if (await isAuthenticated()) redirect('/');

  const { error } = await searchParams;
  const message = error ? messages[error] ?? 'Sign-in failed.' : null;

  return (
    <main className="login-shell">
      <form
        className="login-card"
        action={`${BASE_PATH}/api/login`}
        method="post"
      >
        <div className="brand">
          <strong>Gmail → Discord</strong>
          <span>Sign in to the dashboard</span>
        </div>

        {message ? (
          <div className="banner error" role="alert">
            {message}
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

        <button className="button" type="submit">
          Sign in
        </button>
      </form>
    </main>
  );
}
