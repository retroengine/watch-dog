import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

describe('the next path after sign-in', () => {
  it('keeps a path on this site', () => {
    expect(safeNext('/monitors/abc?range=7d')).toBe('/monitors/abc?range=7d');
  });

  it('refuses anything that would leave the site', () => {
    for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '']) {
      expect(safeNext(next)).toBe('/dashboard');
    }
    expect(safeNext(null)).toBe('/dashboard');
  });
});
