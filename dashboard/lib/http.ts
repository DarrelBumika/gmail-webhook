export function redirectTo(location: string, status = 303): Response {
  return new Response(null, { status, headers: { location } });
}

export function backTo(
  path: string,
  params: Record<string, string> = {},
): Response {
  const query = new URLSearchParams(params).toString();
  return redirectTo(query ? `${path}?${query}` : path);
}
