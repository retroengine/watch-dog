import { describe, expect, it } from 'vitest';
import { routeLabel } from './metrics';

describe('routeLabel', () => {
  it('labels a request with its mount and route template, never the ids in the URL', () => {
    expect(routeLabel('/api/v1/monitors/0b6c8f9e-2f7e-4d0c-9a51-0c1e9f3b2a77?x=1', '/monitors/:id')).toBe(
      '/api/v1/monitors/:id',
    );
    expect(routeLabel('/api/health', '/health')).toBe('/api/health');
    expect(routeLabel('/badge/AbCdEfGh12345678.svg', '/:publicId.svg')).toBe('/badge/:publicId.svg');
    // A heartbeat token is a credential: the label keeps the template only.
    expect(routeLabel(`/hb/${'k'.repeat(43)}/fail`, '/:token/fail')).toBe('/hb/:token/fail');
    expect(routeLabel('/api/auth/sign-in/email', '/api/auth/*splat')).toBe('/api/auth/*splat');
  });

  it("calls anything without a route, or under a mount it doesn't know, unmatched", () => {
    expect(routeLabel('/api/v1/no-such-thing', undefined)).toBe('unmatched');
    expect(routeLabel('/secret-123/monitors/abc', '/monitors/:id')).toBe('unmatched');
    expect(routeLabel('/x', '/a/b')).toBe('unmatched');
  });

  it('matches a wildcard in one pass, and gives up on absurdly deep paths at once', () => {
    expect(routeLabel('/api/auth/a/b/c/d', '/api/auth/*splat')).toBe('/api/auth/*splat');
    expect(routeLabel('/api/auth', '/api/auth/*splat')).toBe('unmatched'); // a wildcard needs a segment
    const deep = `/api/auth${'/a'.repeat(8000)}`; // fits in Node's 16 KB request line
    const started = performance.now();
    expect(routeLabel(deep, '/api/auth/*splat')).toBe('unmatched');
    expect(performance.now() - started).toBeLessThan(50);
  });
});
