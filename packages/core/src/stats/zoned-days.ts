import type { Interval } from './intervals';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function wallClock(ms: number, timeZone: string): { y: number; m: number; d: number; utcOfWall: number } {
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const [y, m, d] = [get('year'), get('month'), get('day')];
  return { y, m, d, utcOfWall: Date.UTC(y, m - 1, d, get('hour'), get('minute'), get('second')) };
}

/** How far the zone's wall clock is ahead of UTC at instant `ms` (IST: +5:30, so 19,800,000). */
function offsetMs(ms: number, timeZone: string): number {
  return wallClock(ms, timeZone).utcOfWall - Math.floor(ms / 1000) * 1000;
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** The calendar day ('YYYY-MM-DD') that instant `ms` falls on in `timeZone`. */
export function zonedDay(ms: number, timeZone: string): string {
  const { y, m, d } = wallClock(ms, timeZone);
  return iso(y, m, d);
}

/**
 * The instant a calendar day starts in `timeZone`. Guess with the offset at UTC midnight, then correct once
 * with the offset at the guess, which differs only when a DST change falls between the two.
 */
export function startOfZonedDay(day: string, timeZone: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const utcMidnight = Date.UTC(y, m - 1, d);
  const guess = utcMidnight - offsetMs(utcMidnight, timeZone);
  return utcMidnight - offsetMs(guess, timeZone);
}

const nextDay = (day: string): string => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return iso(y, m, d + 1);
};

/**
 * The viewer's days that overlap a window, each clipped to it (section 8.4: "a day is a day in the viewer's
 * time zone"). Days are 23 to 25 hours long around DST changes and start at :30 in IST; never 24 × 3600 s.
 */
export function zonedDays(window: Interval, timeZone: string): Array<{ day: string } & Interval> {
  const out: Array<{ day: string } & Interval> = [];
  if (window.end <= window.start) return out;
  for (let day = zonedDay(window.start, timeZone); ; day = nextDay(day)) {
    const start = startOfZonedDay(day, timeZone);
    if (start >= window.end) break;
    const end = startOfZonedDay(nextDay(day), timeZone);
    out.push({ day, start: Math.max(start, window.start), end: Math.min(end, window.end) });
  }
  return out;
}
