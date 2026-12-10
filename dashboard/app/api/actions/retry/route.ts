import { isAuthenticated } from '@/lib/auth';
import { api } from '@/lib/api';
import { backTo } from '@/lib/http';
import { BASE_PATH } from '@/lib/paths';

export async function POST(request: Request): Promise<Response> {
  if (!(await isAuthenticated())) {
    return backTo(`${BASE_PATH}/login`);
  }

  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  if (!id) return backTo(`${BASE_PATH}/activity`, { error: 'missing_id' });

  try {
    await api(`/deliveries/${encodeURIComponent(id)}/retry`, { method: 'POST' });
    return backTo(`${BASE_PATH}/activity/${encodeURIComponent(id)}`, {
      retried: '1',
    });
  } catch (error) {
    return backTo(`${BASE_PATH}/activity/${encodeURIComponent(id)}`, {
      error: error instanceof Error ? error.message : 'retry_failed',
    });
  }
}
