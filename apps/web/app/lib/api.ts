/** An error response from the API, in the shape every route uses (section 11.4). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string[]> | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type ErrorBody = { error?: { code?: string; message?: string; fields?: Record<string, string[]> } };

/**
 * The one place the web app calls the API (section M9 step 3). Same origin, so the session cookie goes
 * along and the browser sends the Origin header the API's CSRF check wants on every write.
 */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(path, {
    ...rest,
    headers: { ...(json !== undefined && { 'Content-Type': 'application/json' }), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: 'same-origin',
  });
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (body as ErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      e?.code ?? 'INTERNAL_ERROR',
      e?.message ?? 'Something went wrong',
      e?.fields ?? null,
    );
  }
  return body as T;
}

export const isApiError = (e: unknown, code?: string): e is ApiError =>
  e instanceof ApiError && (code === undefined || e.code === code);

/** Query keys in one place, so invalidation after a live event or a mutation hits exactly what changed. */
export const queryKeys = {
  me: ['me'] as const,
  monitors: ['monitors'] as const,
  monitor: (id: string) => ['monitors', id] as const,
  stats: (id: string, range: string) => ['monitors', id, 'stats', range] as const,
  checks: (id: string) => ['monitors', id, 'checks'] as const,
  monitorIncidents: (id: string) => ['monitors', id, 'incidents'] as const,
  pings: (id: string) => ['monitors', id, 'pings'] as const,
  siteChecks: (id: string) => ['monitors', id, 'site-checks'] as const,
  pushConfig: ['push-config'] as const,
  summary: ['summary'] as const,
  incidents: ['incidents'] as const,
  incident: (id: string) => ['incidents', id] as const,
  channels: ['channels'] as const,
  testRun: (id: string) => ['test-runs', id] as const,
  maintenance: ['maintenance-windows'] as const,
  statusPages: ['status-pages'] as const,
  statusPage: (id: string) => ['status-pages', id] as const,
  publicStatus: (slug: string) => ['public-status', slug] as const,
  // Admin (M11): everything starts with 'admin', so one invalidation refreshes every admin page.
  admin: ['admin'] as const,
  adminUsers: (q: string) => ['admin', 'users', q] as const,
  adminUser: (id: string) => ['admin', 'user', id] as const,
  adminPlans: ['admin', 'plans'] as const,
  adminHosts: ['admin', 'blocked-hosts'] as const,
  adminTargets: ['admin', 'top-targets'] as const,
  adminSystem: ['admin', 'system'] as const,
  adminFeedback: ['admin', 'feedback'] as const,
  adminAudit: (actorId: string, before: number | null) => ['admin', 'audit', actorId, before] as const,
};
