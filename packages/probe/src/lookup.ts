import type { LookupAddress, LookupOptions } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { isAllowedAddress, type TargetPolicy } from '@watchdog/core';
import { errorCode } from './classify';
import { ProbeError } from './errors';
import type { Marks, Resolver } from './types';

type Address = { address: string; family: 4 | 6 };
type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * The probe's own DNS lookup, passed to http.request (section M1 step 4).
 *
 * Resolves with c-ares (no libuv thread pool), refuses the whole request if ANY address is not allowed,
 * and hands Node exactly the addresses it checked, so the socket connects to a checked address and a
 * second, different DNS answer (rebinding) never reaches a socket.
 */
export function createSafeLookup(resolver: Resolver, policy: TargetPolicy, marks: Marks): LookupFunction {
  const lookup = (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    marks.dnsStart ??= performance.now();
    resolveAll(resolver, hostname).then(
      (all) => {
        marks.dnsEnd = performance.now();
        // Check every answer, not only the family Node asked for: one private address refuses the name.
        const refused = all.find((a) => !isAllowedAddress(a.address, policy));
        if (refused) {
          callback(
            new ProbeError('blocked_target', `${hostname} resolves to a private or reserved address`, marks),
            '',
            4,
          );
          return;
        }
        const family = familyOf(options.family);
        const wanted = family === 0 ? all : all.filter((a) => a.family === family);
        const first = wanted[0];
        if (!first) {
          callback(new ProbeError('dns', `No address for ${hostname}`, marks, 'ENOTFOUND'), '', 4);
          return;
        }
        // Happy Eyeballs (autoSelectFamily) asks for every address with `all: true`.
        if (options.all) callback(null, wanted);
        else callback(null, first.address, first.family);
      },
      (error: unknown) => {
        marks.dnsEnd = performance.now();
        const code = errorCode(error) || 'ENOTFOUND';
        callback(new ProbeError('dns', `DNS lookup for ${hostname} failed (${code})`, marks, code), '', 4);
      },
    );
  };
  return lookup as LookupFunction;
}

function familyOf(family: LookupOptions['family']): 0 | 4 | 6 {
  if (family === 4 || family === 'IPv4') return 4;
  if (family === 6 || family === 'IPv6') return 6;
  return 0;
}

async function resolveAll(resolver: Resolver, host: string): Promise<Address[]> {
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  const addresses: Address[] = [
    ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 as const })) : []),
    ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 as const })) : []),
  ];
  if (addresses.length === 0) {
    throw v4.status === 'rejected'
      ? v4.reason
      : Object.assign(new Error(`No address for ${host}`), { code: 'ENOTFOUND' });
  }
  return addresses;
}
