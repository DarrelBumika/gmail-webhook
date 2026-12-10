import { isAuthenticated } from '@/lib/auth';
import { apiBaseUrl, apiKey } from '@/lib/env';
import { backTo, redirectTo } from '@/lib/http';
import { BASE_PATH } from '@/lib/paths';

export async function GET(): Promise<Response> {
  if (!(await isAuthenticated())) {
    return redirectTo(`${BASE_PATH}/login`);
  }

  try {
    const response = await fetch(`${apiBaseUrl()}/auth/google`, {
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'x-api-key': apiKey() },
    });
    const location = response.headers.get('location');
    if (!location) {
      return backTo(`${BASE_PATH}/mailboxes`, { error: 'connect_failed' });
    }
    return redirectTo(location);
  } catch {
    return backTo(`${BASE_PATH}/mailboxes`, { error: 'connect_failed' });
  }
}
