import { apiBaseUrl, apiKey } from './env';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      'x-api-key': apiKey(),
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new ApiError(
      response.status,
      `${response.status} ${detail.replace(/\s+/g, ' ').slice(0, 300)}`.trim(),
    );
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function apiResult<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ data: T } | { error: string }> {
  try {
    return { data: await api<T>(path, init) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
