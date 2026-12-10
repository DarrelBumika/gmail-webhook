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
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (response.status === 401) {
    window.dispatchEvent(new Event('dashboard:unauthorized'));
    throw new ApiError(401, 'Session expired. Sign in again.');
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new ApiError(
      response.status,
      `${response.status} ${detail.replace(/\s+/g, ' ').trim().slice(0, 300)}`.trim(),
    );
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function apiResult<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ data: T } | { error: ApiError }> {
  try {
    return { data: await api<T>(path, init) };
  } catch (error) {
    if (error instanceof ApiError) return { error };
    throw error;
  }
}
