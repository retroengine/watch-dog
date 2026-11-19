import { describe, expect, it } from 'vitest';
import { isValidTimeZone } from './time-zones';

describe('isValidTimeZone', () => {
  it.each(['UTC', 'Asia/Kolkata', 'Asia/Calcutta', 'Europe/London', 'America/New_York'])('accepts %s', (tz) => {
    expect(isValidTimeZone(tz)).toBe(true);
  });

  it.each(['', 'Mars/Olympus', 'IST+5:30', 'x'.repeat(65)])('rejects %j', (tz) => {
    expect(isValidTimeZone(tz)).toBe(false);
  });
});
