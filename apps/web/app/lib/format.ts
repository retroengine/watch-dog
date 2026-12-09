/**
 * Formatting for times, durations and numbers. Times always carry their zone ("10:05 IST", section M9 code
 * style) and use the profile's time zone, not the browser's, so they match alert messages and uptime bars.
 */

const abbrCache = new Map<string, string>();

/** A short zone name: IST, PST, CET, UTC. Falls back to "GMT+5:30" when no locale has a name for it. */
export function zoneAbbr(timeZone: string, at = new Date()): string {
  const key = `${timeZone}|${at.getUTCFullYear()}-${at.getUTCMonth()}`; // DST can change the name by month
  const hit = abbrCache.get(key);
  if (hit) return hit;
  let fallback = timeZone;
  for (const locale of ['en-US', 'en-GB', 'en-IN']) {
    const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value;
    if (!name) continue;
    if (!/^(GMT|UTC)[+-]/.test(name)) {
      abbrCache.set(key, name);
      return name;
    }
    if (fallback === timeZone) fallback = name;
  }
  abbrCache.set(key, fallback);
  return fallback;
}

const parts = (iso: string | Date, timeZone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).format(new Date(iso));

/** "10:05 IST" */
export function formatTime(iso: string | Date, timeZone: string): string {
  return `${parts(iso, timeZone, { hour: '2-digit', minute: '2-digit', hour12: false })} ${zoneAbbr(timeZone, new Date(iso))}`;
}

/** "9 Dec, 10:05 IST" */
export function formatDateTime(iso: string | Date, timeZone: string): string {
  const date = parts(iso, timeZone, { day: 'numeric', month: 'short' });
  return `${date}, ${formatTime(iso, timeZone)}`;
}

/** "9 Dec 2026" */
export function formatDate(iso: string | Date, timeZone: string): string {
  return parts(iso, timeZone, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "3 min ago", "just now": for "last checked", where the exact time is in a title attribute. */
export function formatAgo(iso: string, now = Date.now()): string {
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** "1 h 5 min", "42 s", "3 d 4 h": the two largest units. */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const units: [number, string][] = [
    [86_400, 'd'],
    [3600, 'h'],
    [60, 'min'],
    [1, 's'],
  ];
  const out: string[] = [];
  let rest = s;
  for (const [size, label] of units) {
    if (rest >= size) {
      out.push(`${Math.floor(rest / size)} ${label}`);
      rest %= size;
    }
    if (out.length === 2) break;
  }
  return out.join(' ');
}

/** About how long until detection, in plain words: "about 7 minutes". */
export function formatApprox(seconds: number): string {
  if (seconds < 90) return `about ${Math.round(seconds)} seconds`;
  if (seconds < 90 * 60) return `about ${Math.round(seconds / 60)} minutes`;
  return `about ${Math.round(seconds / 3600)} hours`;
}

/**
 * Uptime as a percentage with enough digits to tell 99.9 from 99.99, never rounded up to 100% unless it is.
 */
export function formatUptime(u: number | null): string {
  if (u === null) return '—';
  if (u >= 1) return '100%';
  const pct = u * 100;
  const digits = pct >= 99.99 ? 3 : pct >= 99 ? 2 : 1;
  const factor = 10 ** digits;
  return `${(Math.floor(pct * factor) / factor).toFixed(digits)}%`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  return ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
