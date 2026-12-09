import { describe, expect, it } from 'vitest';
import { startOfZonedDay, zonedDay, zonedDays } from './zoned-days';

const at = (s: string) => Date.parse(s);

describe('zonedDay', () => {
  it('puts 20:00 UTC on the next day in IST', () => {
    expect(zonedDay(at('2026-10-29T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-10-30');
    expect(zonedDay(at('2026-10-29T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-10-29');
  });
});

describe('startOfZonedDay', () => {
  it('starts an IST day at 18:30 UTC the evening before', () => {
    expect(new Date(startOfZonedDay('2026-10-30', 'Asia/Kolkata')).toISOString()).toBe('2026-10-29T18:30:00.000Z');
  });

  it('follows daylight saving time in New York', () => {
    expect(new Date(startOfZonedDay('2026-07-01', 'America/New_York')).toISOString()).toBe('2026-07-01T04:00:00.000Z');
    expect(new Date(startOfZonedDay('2026-12-01', 'America/New_York')).toISOString()).toBe('2026-12-01T05:00:00.000Z');
  });
});

describe('zonedDays', () => {
  it('splits a UTC window into IST days, clipping the first and last', () => {
    const days = zonedDays({ start: at('2026-10-29T12:00:00Z'), end: at('2026-10-31T00:00:00Z') }, 'Asia/Kolkata');
    expect(days.map((d) => d.day)).toEqual(['2026-10-29', '2026-10-30', '2026-10-31']);
    expect(days[0]!.start).toBe(at('2026-10-29T12:00:00Z'));
    expect(days[1]).toEqual({ day: '2026-10-30', start: at('2026-10-29T18:30:00Z'), end: at('2026-10-30T18:30:00Z') });
    expect(days[2]!.end).toBe(at('2026-10-31T00:00:00Z'));
  });

  it('gives a 25-hour day when New York leaves daylight saving time', () => {
    const [day] = zonedDays({ start: at('2026-11-01T04:00:00Z'), end: at('2026-11-02T05:00:00Z') }, 'America/New_York');
    expect(day!.end - day!.start).toBe(25 * 3600_000);
  });

  it('returns nothing for an empty window', () => {
    expect(zonedDays({ start: 1000, end: 1000 }, 'UTC')).toEqual([]);
  });
});
