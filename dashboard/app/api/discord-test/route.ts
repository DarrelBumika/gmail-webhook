import { isAuthenticated } from '@/lib/auth';
import { apiBaseUrl, apiKey } from '@/lib/env';

export async function POST(): Promise<Response> {
  if (!(await isAuthenticated())) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const response = await fetch(`${apiBaseUrl()}/discord/test`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'x-api-key': apiKey() },
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : 'discord_test_failed',
      },
      { status: 502 },
    );
  }
}
