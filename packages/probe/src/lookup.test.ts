import type { LookupAddress } from 'node:dns';
import { SAFE_TARGET_POLICY } from '@watchdog/core';
import { describe, expect, it } from 'vitest';
import { ProbeError } from './errors';
import { createSafeLookup } from './lookup';
import type { Marks, Resolver } from './types';

function fakeResolver(v4: string[] | Error, v6: string[] | Error = []): Resolver {
  const answer = (value: string[] | Error) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value));
  return { resolve4: () => answer(v4), resolve6: () => answer(v6) };
}

type Outcome = { error: NodeJS.ErrnoException | null; address: string | LookupAddress[]; family?: number };

function lookupWith(resolver: Resolver, options: { all?: boolean; family?: number } = {}, policy = SAFE_TARGET_POLICY) {
  const marks: Marks = { start: performance.now() };
  const lookup = createSafeLookup(resolver, policy, marks);
  return new Promise<Outcome & { marks: Marks }>((resolve) => {
    // The cast mirrors how Node calls lookup: options may carry `all`, and the callback may get an array.
    (lookup as unknown as (h: string, o: object, cb: (...args: unknown[]) => void) => void)(
      'site.test',
      options,
      (error, address, family) =>
        resolve({
          error: error as Outcome['error'],
          address: address as Outcome['address'],
          family: family as number,
          marks,
        }),
    );
  });
}

describe('createSafeLookup', () => {
  it('blocks a name that resolves only to a private address', async () => {
    const { error } = await lookupWith(fakeResolver(['10.0.0.5']));
    expect(error).toBeInstanceOf(ProbeError);
    expect((error as unknown as ProbeError).reason).toBe('blocked_target');
  });

  it('blocks a name with one public and one private address', async () => {
    const { error } = await lookupWith(fakeResolver(['93.184.215.14'], ['::1']), { all: true });
    expect((error as unknown as ProbeError).reason).toBe('blocked_target');
  });

  it('blocks a private address even when only the other family was asked for', async () => {
    const { error } = await lookupWith(fakeResolver(['8.8.8.8', '127.0.0.1']), { family: 4 });
    expect((error as unknown as ProbeError).reason).toBe('blocked_target');
  });

  it('returns every address when Node asks with all: true', async () => {
    const { error, address } = await lookupWith(fakeResolver(['93.184.215.14'], ['2606:4700:4700::1111']), {
      all: true,
    });
    expect(error).toBeNull();
    expect(address).toEqual([
      { address: '93.184.215.14', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]);
  });

  it('returns one address and its family without all', async () => {
    const { error, address, family } = await lookupWith(fakeResolver(['93.184.215.14']));
    expect(error).toBeNull();
    expect(address).toBe('93.184.215.14');
    expect(family).toBe(4);
  });

  it('filters by the requested family', async () => {
    const { address, family } = await lookupWith(fakeResolver(['93.184.215.14'], ['2606:4700:4700::1111']), {
      family: 6,
    });
    expect(address).toBe('2606:4700:4700::1111');
    expect(family).toBe(6);
  });

  it('reports DNS failures as dns with their code', async () => {
    const notFound = Object.assign(new Error('queryA ENOTFOUND site.test'), { code: 'ENOTFOUND' });
    const { error, marks } = await lookupWith(fakeResolver(notFound, notFound));
    expect(error).toBeInstanceOf(ProbeError);
    expect((error as unknown as ProbeError).reason).toBe('dns');
    expect((error as unknown as ProbeError).code).toBe('ENOTFOUND');
    expect(marks.dnsEnd).toBeGreaterThanOrEqual(marks.dnsStart ?? Infinity);
  });

  it('classifies a refusing DNS server as dns, not refused', async () => {
    const refused = Object.assign(new Error('queryA ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const { error } = await lookupWith(fakeResolver(refused, refused));
    expect((error as unknown as ProbeError).reason).toBe('dns');
  });

  it('allows private answers when the policy allows private targets', async () => {
    const { error, address } = await lookupWith(
      fakeResolver(['127.0.0.1']),
      {},
      { ...SAFE_TARGET_POLICY, allowPrivateTargets: true },
    );
    expect(error).toBeNull();
    expect(address).toBe('127.0.0.1');
  });
});
