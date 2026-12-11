import { z } from 'zod';

/** IANA's RDAP bootstrap file for domains (RFC 9224): which servers answer for which TLDs. */
export const RDAP_BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';

const Bootstrap = z.object({
  services: z.array(z.tuple([z.array(z.string()), z.array(z.string())]).rest(z.unknown())),
});

/** TLD (lower case, as IANA lists it) → the RDAP base URL to use, ending in `/`. */
export type RdapServers = ReadonlyMap<string, string>;

/**
 * Reads the bootstrap file (external data, so parsed, not trusted). Only `https` servers are kept: the
 * answer decides when we alert about someone's domain, so it shouldn't come over plain HTTP. Returns
 * null when the file isn't a bootstrap file at all.
 */
export function parseRdapBootstrap(json: unknown): RdapServers | null {
  const parsed = Bootstrap.safeParse(json);
  if (!parsed.success) return null;
  const servers = new Map<string, string>();
  for (const [tlds, urls] of parsed.data.services) {
    const url = urls.find((u) => URL.parse(u)?.protocol === 'https:');
    if (!url) continue;
    const base = url.endsWith('/') ? url : `${url}/`;
    for (const tld of tlds) servers.set(tld.toLowerCase(), base);
  }
  return servers;
}

/**
 * The RDAP server for a registrable domain: the longest listed suffix wins (RFC 9224 section 4), so a
 * second-level entry such as `co.uk`, if IANA ever lists one, beats `uk`. Null means the TLD has no RDAP.
 */
export function rdapServerFor(servers: RdapServers, domain: string): string | null {
  const labels = domain.toLowerCase().split('.');
  for (let i = 1; i < labels.length; i++) {
    const server = servers.get(labels.slice(i).join('.'));
    if (server) return server;
  }
  return null;
}

/** `<server>domain/<domain>`, with the domain in punycode as stored, so nothing needs escaping but checking. */
export function rdapDomainUrl(server: string, domain: string): string {
  return new URL(`domain/${encodeURIComponent(domain)}`, server).href;
}

const Entity = z.looseObject({
  roles: z.array(z.string()).optional(),
  vcardArray: z.unknown().optional(),
});

const DomainResponse = z.looseObject({
  events: z.array(z.looseObject({ eventAction: z.string(), eventDate: z.string() })).optional(),
  entities: z.array(Entity).optional(),
});

export type RdapDomain = { expiresAt: Date | null; registrar: string | null };

/** The `fn` (formatted name) of a jCard (RFC 7095): `["vcard", [["fn", {}, "text", "Name"], ...]]`. */
function vcardName(vcard: unknown): string | null {
  if (!Array.isArray(vcard) || !Array.isArray(vcard[1])) return null;
  for (const prop of vcard[1] as unknown[]) {
    if (Array.isArray(prop) && prop[0] === 'fn' && typeof prop[3] === 'string')
      return prop[3].trim().slice(0, 200) || null;
  }
  return null;
}

/**
 * A domain's expiry and registrar from an RDAP response (RFC 9083): the `eventDate` of the event whose
 * `eventAction` is `expiration`, and the `fn` of the entity with the `registrar` role. Either can be
 * missing; some registries don't publish expiry at all. Returns null when the response isn't a domain.
 */
export function parseRdapDomain(json: unknown): RdapDomain | null {
  const parsed = DomainResponse.safeParse(json);
  if (!parsed.success) return null;
  const event = parsed.data.events?.find((e) => e.eventAction.toLowerCase() === 'expiration');
  const date = event ? new Date(event.eventDate) : null;
  const registrar = parsed.data.entities?.find((e) => e.roles?.includes('registrar'));
  return {
    expiresAt: date && !Number.isNaN(date.getTime()) ? date : null,
    registrar: registrar ? vcardName(registrar.vcardArray) : null,
  };
}
