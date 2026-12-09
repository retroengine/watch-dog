/**
 * <input type="datetime-local"> has no time zone. The app shows times in the profile's zone (section M9),
 * so a value typed there means that wall-clock time in that zone, not the browser's. These convert both ways.
 */

function offsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return wall - Math.floor(ms / 1000) * 1000;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * '2026-12-10T22:00' in Asia/Kolkata → '2026-12-10T16:30:00.000Z'. Guess with the offset at the wall time
 * read as UTC, then correct once with the offset at the guess (differs only across a DST change). A time
 * that doesn't exist (skipped by DST) lands just after the gap. Null for anything malformed.
 */
export function localInputToIso(value: string, timeZone: string): string | null {
  const m = LOCAL.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  const guess = wallAsUtc - offsetMs(wallAsUtc, timeZone);
  return new Date(wallAsUtc - offsetMs(guess, timeZone)).toISOString();
}

/** An instant as the zone's wall clock, for an input's value: '2026-12-10T22:00'. */
export function isoToLocalInput(iso: string | Date, timeZone: string): string {
  const ms = new Date(iso).getTime();
  return new Date(ms + offsetMs(ms, timeZone)).toISOString().slice(0, 16);
}
