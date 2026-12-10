import { isAuthenticated } from '@/lib/auth';
import { backTo } from '@/lib/http';
import { BASE_PATH } from '@/lib/paths';
import { api } from '@/lib/api';
import type { SettingsResponse } from '@/lib/types';

export async function POST(request: Request): Promise<Response> {
  if (!(await isAuthenticated())) {
    return backTo(`${BASE_PATH}/login`);
  }

  const form = await request.formData();
  const model = String(form.get('model') ?? '').trim();
  const channel = String(form.get('discordChannelId') ?? '').trim();

  const payload = {
    systemPrompt: String(form.get('systemPrompt') ?? ''),
    userPromptTemplate: String(form.get('userPromptTemplate') ?? ''),
    model: model || null,
    temperature: Number(form.get('temperature') ?? 0.2),
    discordChannelId: channel || null,
    enabled: form.get('enabled') === 'on',
  };

  try {
    await api<SettingsResponse>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return backTo(`${BASE_PATH}/prompt`, { saved: '1' });
  } catch (error) {
    return backTo(`${BASE_PATH}/prompt`, {
      error: error instanceof Error ? error.message : 'save_failed',
    });
  }
}
