import { destroySession } from '@/lib/auth';
import { redirectTo } from '@/lib/http';
import { BASE_PATH } from '@/lib/paths';

export async function POST(): Promise<Response> {
  await destroySession();
  return redirectTo(`${BASE_PATH}/login`);
}
