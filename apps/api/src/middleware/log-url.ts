/**
 * The request URL as it may appear in logs. Better Auth puts one-time tokens in URLs (the verification
 * link's query, the reset link's path), alert links carry signed tokens in their query, and a heartbeat's
 * ping URL is its only credential, so those URLs lose their query and token segments (section 13.6).
 */
export function safeLogUrl(url: string): string {
  if (!isSensitiveUrl(url)) return url;
  const path = url.split('?', 1)[0] ?? url;
  return path
    .replace(/^(\/api\/auth\/reset-password\/)[^/]+/i, '$1[redacted]')
    .replace(/^\/hb\/[^/]+/i, '/hb/[redacted]');
}

type SerializedReq = { url: string; query?: unknown; params?: unknown };

/** pino-http's request serializer: also drops Express's parsed query and params on those URLs. */
export function safeLogReq<T extends SerializedReq>(req: T): T {
  if (!isSensitiveUrl(req.url)) return req;
  const { query: _query, params: _params, ...rest } = req;
  return { ...rest, url: safeLogUrl(req.url) } as T;
}

/** Express matches paths case-insensitively, so `/HB/<token>` reaches the same handler: compare in lower case. */
function isSensitiveUrl(url: string): boolean {
  const path = url.toLowerCase();
  return (
    path.startsWith('/api/auth/') ||
    path.startsWith('/api/v1/alerts/') ||
    path.startsWith('/hb/') ||
    /[?&]token=/i.test(url)
  );
}
