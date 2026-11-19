import net from 'node:net';

// IANA special-purpose IPv4 ranges that must never be probed (section 16.2).
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation (TEST-NET-1)
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation (TEST-NET-2)
  ['203.0.113.0', 24], // documentation (TEST-NET-3)
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, including broadcast 255.255.255.255
];

// Ranges inside global unicast 2000::/3 that still reach internal or translated hosts.
const BLOCKED_V6: ReadonlyArray<readonly [string, number]> = [
  ['2001::', 23], // IETF protocol assignments: Teredo 2001::/32, benchmarking, ORCHID
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: embeds an IPv4 address
  ['3fff::', 20], // documentation (2024)
];
// Outside 2000::/3, so the allowlist already rejects them; listed so the intent is explicit.
const BLOCKED_V6_OUTSIDE_GLOBAL: ReadonlyArray<readonly [string, number]> = [
  ['64:ff9b::', 96], // NAT64: embeds an IPv4 address
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
];

const blockedV4 = new net.BlockList();
for (const [address, prefix] of BLOCKED_V4) blockedV4.addSubnet(address, prefix, 'ipv4');

const globalUnicastV6 = new net.BlockList();
globalUnicastV6.addSubnet('2000::', 3, 'ipv6');

const blockedV6 = new net.BlockList();
for (const [address, prefix] of [...BLOCKED_V6, ...BLOCKED_V6_OUTSIDE_GLOBAL]) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

/**
 * True only for addresses on the public internet.
 *
 * IPv4 uses a blocklist. IPv6 uses an allowlist: only global unicast (2000::/3) minus the ranges above.
 * That also rejects ::1, fc00::/7, fe80::/10, multicast and IPv4-mapped (::ffff:a.b.c.d) addresses.
 */
export function isPublicAddress(address: string): boolean {
  switch (net.isIP(address)) {
    case 4:
      return !blockedV4.check(address, 'ipv4');
    case 6:
      return globalUnicastV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
    default:
      return false;
  }
}
