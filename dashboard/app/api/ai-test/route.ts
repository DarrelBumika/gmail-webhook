import { isAuthenticated } from '@/lib/auth';
import { apiBaseUrl, apiKey } from '@/lib/env';

export async function POST(request: Request): Promise<Response> {
  if (!(await isAuthenticated())) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  try {
    const response = await fetch(`${apiBaseUrl()}/ai/test`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'x-api-key': apiKey(),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'ai_test_failed' },
      { status: 502 },
    );
  }
}
