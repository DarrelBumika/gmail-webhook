export function apiBaseUrl(): string {
  const url = process.env.API_BASE_URL;
  if (!url) throw new Error('API_BASE_URL is required');
  return url.replace(/\/+$/, '');
}

export function apiKey(): string {
  const key = process.env.API_KEY;
  if (!key) throw new Error('API_KEY is required');
  return key;
}
