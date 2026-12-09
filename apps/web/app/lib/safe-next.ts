/**
 * Where to go after signing in. Only a path on this site: "//evil.example" or "https://…" would turn the
 * sign-in page into an open redirect.
 */
export function safeNext(next: string | null | undefined, fallback = '/dashboard'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
  return next;
}
