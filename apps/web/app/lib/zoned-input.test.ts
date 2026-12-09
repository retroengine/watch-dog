import { describe, expect, it } from 'vitest';
import { isoToLocalInput, localInputToIso } from './zoned-input';

describe('localInputToIso', () => {
  it('reads the input as wall-clock time in the given zone, not the browser zone', () => {
    expect(localInputToIso('2026-12-10T22:00', 'Asia/Kolkata')).toBe('2026-12-10T16:30:00.000Z');
    expect(localInputToIso('2026-12-10T22:00', 'UTC')).toBe('2026-12-10T22:00:00.000Z');
    expect(localInputToIso('2026-07-01T09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z'); // EDT
    expect(localInputToIso('2026-12-01T09:00', 'America/New_York')).toBe('2026-12-01T14:00:00.000Z'); // EST
  });

  it('handles the hour after a DST change', () => {
    // New York springs forward at 02:00 on 8 March 2026; 03:30 is EDT.
    expect(localInputToIso('2026-03-08T03:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
  });

  it('rejects anything that is not a datetime-local value', () => {
    expect(localInputToIso('', 'UTC')).toBeNull();
    expect(localInputToIso('2026-12-10 22:00', 'UTC')).toBeNull();
  });
});

describe('isoToLocalInput', () => {
  it('is the inverse of localInputToIso', () => {
    for (const zone of ['Asia/Kolkata', 'America/New_York', 'Europe/London', 'UTC']) {
      const local = '2026-12-10T22:15';
      expect(isoToLocalInput(localInputToIso(local, zone)!, zone)).toBe(local);
    }
  });
});
