import { describe, expect, it } from 'vitest';
import { formatApprox, formatDuration, formatTime, formatUptime, zoneAbbr } from './format';

describe('times carry their zone', () => {
  it('names India Standard Time IST, whatever the browser locale', () => {
    expect(zoneAbbr('Asia/Kolkata', new Date('2026-12-09T04:35:00Z'))).toBe('IST');
    expect(formatTime('2026-12-09T04:35:00Z', 'Asia/Kolkata')).toBe('10:05 IST');
  });

  it('follows daylight saving time', () => {
    expect(zoneAbbr('America/New_York', new Date('2026-07-01T12:00:00Z'))).toBe('EDT');
    expect(zoneAbbr('America/New_York', new Date('2026-12-01T12:00:00Z'))).toBe('EST');
  });

  it('shows UTC as UTC', () => {
    expect(formatTime('2026-12-09T04:35:00Z', 'UTC')).toBe('04:35 UTC');
  });
});

describe('uptime percentages', () => {
  it('never rounds up to 100% when there was downtime', () => {
    expect(formatUptime(0.99999)).toBe('99.999%');
    expect(formatUptime(0.999999)).toBe('99.999%');
    expect(formatUptime(1)).toBe('100%');
  });

  it('shows enough digits to tell 99.9 from 99.99, and a dash when nothing was observed', () => {
    expect(formatUptime(0.999)).toBe('99.90%');
    expect(formatUptime(1 - 1 / 24)).toBe('95.8%');
    expect(formatUptime(null)).toBe('—');
  });
});

describe('durations', () => {
  it('uses the two largest units', () => {
    expect(formatDuration(42_000)).toBe('42 s');
    expect(formatDuration(3_900_000)).toBe('1 h 5 min');
    expect(formatDuration(3 * 86_400_000 + 4 * 3_600_000 + 5000)).toBe('3 d 4 h');
  });

  it('says how long detection takes in plain words', () => {
    expect(formatApprox(390)).toBe('about 7 minutes');
    expect(formatApprox(45)).toBe('about 45 seconds');
  });
});
