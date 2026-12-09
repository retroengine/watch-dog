import { describe, expect, it } from 'vitest';
import { createTtlCache } from './ttl-cache';

function setup(maxEntries = 10) {
  let t = 0;
  const cache = createTtlCache<string>({ ttlMs: 30_000, maxEntries, now: () => t });
  let loads = 0;
  const load = (value: string) => () => {
    loads += 1;
    return Promise.resolve(value);
  };
  return { cache, load, loads: () => loads, advance: (ms: number) => (t += ms) };
}

describe('createTtlCache', () => {
  it('serves a second request within the TTL from memory', async () => {
    const { cache, load, loads, advance } = setup();
    expect(await cache.get('acme', load('v1'))).toBe('v1');
    advance(29_999);
    expect(await cache.get('acme', load('v2'))).toBe('v1');
    expect(loads()).toBe(1);
  });

  it('loads again once the TTL has passed', async () => {
    const { cache, load, advance } = setup();
    await cache.get('acme', load('v1'));
    advance(30_000);
    expect(await cache.get('acme', load('v2'))).toBe('v2');
  });

  it('shares one load between requests that arrive while it is running', async () => {
    const { cache, advance } = setup();
    let release: (v: string) => void = () => {};
    let loads = 0;
    const slow = () => {
      loads += 1;
      return new Promise<string>((resolve) => (release = resolve));
    };
    const a = cache.get('acme', slow);
    const b = cache.get('acme', slow);
    advance(10);
    release('v1');
    expect(await Promise.all([a, b])).toEqual(['v1', 'v1']);
    expect(loads).toBe(1);
  });

  it('never caches a failure', async () => {
    const { cache, load } = setup();
    await expect(cache.get('nope', () => Promise.reject(new Error('404')))).rejects.toThrow('404');
    expect(await cache.get('nope', load('found'))).toBe('found');
  });

  it('forgets a key when told to', async () => {
    const { cache, load } = setup();
    await cache.get('acme', load('v1'));
    cache.delete('acme');
    expect(await cache.get('acme', load('v2'))).toBe('v2');
  });

  it('keeps at most maxEntries keys, dropping the oldest', async () => {
    const { cache, load, loads } = setup(2);
    await cache.get('a', load('a'));
    await cache.get('b', load('b'));
    await cache.get('c', load('c'));
    expect(cache.size).toBe(2);
    await cache.get('b', load('b2'));
    expect(loads()).toBe(3); // b was still cached
    expect(await cache.get('a', load('a2'))).toBe('a2'); // a had been dropped
  });
});
