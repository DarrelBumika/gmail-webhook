import { checkPassword, createSession } from '@/lib/auth';
import { backTo, redirectTo } from '@/lib/http';
import { BASE_PATH } from '@/lib/paths';
import {
  clearFailures,
  clientKey,
  isThrottled,
  recordFailure,
} from '@/lib/throttle';

export async function POST(request: Request): Promise<Response> {
  const ip = clientKey(request);
  if (isThrottled(ip)) {
    return backTo(`${BASE_PATH}/login`, { error: 'throttled' });
  }

  const form = await request.formData();
  const password = String(form.get('password') ?? '');

  let accepted = false;
  try {
    accepted = checkPassword(password);
  } catch {
    return backTo(`${BASE_PATH}/login`, { error: 'not_configured' });
  }

  if (!accepted) {
    recordFailure(ip);
    return backTo(`${BASE_PATH}/login`, { error: 'invalid' });
  }

  clearFailures(ip);
  await createSession();
  return redirectTo(`${BASE_PATH}/`);
}
