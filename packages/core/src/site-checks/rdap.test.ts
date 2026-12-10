import { describe, expect, it } from 'vitest';
import { parseRdapBootstrap, parseRdapDomain, rdapDomainUrl, rdapServerFor } from './rdap';

const bootstrap = {
  version: '1.0',
  services: [
    [
      ['com', 'net'],
      ['http://rdap.example/com/', 'https://rdap.example/com/v1/'],
    ],
    [['uk'], ['https://rdap.nominet.example']],
    [['co.uk'], ['https://rdap.co-uk.example/']],
    [['insecure'], ['http://only-http.example/']],
  ],
};

describe('RDAP parsing', () => {
  it('reads the bootstrap file, keeping only https servers and adding the trailing slash', () => {
    const servers = parseRdapBootstrap(bootstrap)!;
    expect(servers.get('com')).toBe('https://rdap.example/com/v1/');
    expect(servers.get('uk')).toBe('https://rdap.nominet.example/');
    expect(servers.has('insecure')).toBe(false);
    expect(parseRdapBootstrap({ services: 'nope' })).toBeNull();
    expect(parseRdapBootstrap('<html>')).toBeNull();
  });

  it('picks the longest listed suffix, and null for a TLD without RDAP', () => {
    const servers = parseRdapBootstrap(bootstrap)!;
    expect(rdapServerFor(servers, 'example.co.uk')).toBe('https://rdap.co-uk.example/');
    expect(rdapServerFor(servers, 'example.org.uk')).toBe('https://rdap.nominet.example/');
    expect(rdapServerFor(servers, 'Example.COM')).toBe('https://rdap.example/com/v1/');
    expect(rdapServerFor(servers, 'example.org')).toBeNull();
    expect(rdapDomainUrl('https://rdap.example/com/v1/', 'example.com')).toBe(
      'https://rdap.example/com/v1/domain/example.com',
    );
  });

  it("reads the expiration event and the registrar's formatted name", () => {
    const parsed = parseRdapDomain({
      objectClassName: 'domain',
      events: [
        { eventAction: 'registration', eventDate: '2015-04-01T00:00:00Z' },
        { eventAction: 'expiration', eventDate: '2027-04-01T00:00:00Z' },
      ],
      entities: [
        { roles: ['technical'], vcardArray: ['vcard', [['fn', {}, 'text', 'Not this one']]] },
        {
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['version', {}, 'text', '4.0'],
              ['fn', {}, 'text', 'Example Registrar'],
            ],
          ],
        },
      ],
    });
    expect(parsed).toEqual({ expiresAt: new Date('2027-04-01T00:00:00Z'), registrar: 'Example Registrar' });
  });

  it('reports a missing or unreadable expiry as null rather than guessing', () => {
    expect(parseRdapDomain({ events: [{ eventAction: 'expiration', eventDate: 'soon' }] })).toEqual({
      expiresAt: null,
      registrar: null,
    });
    expect(parseRdapDomain({ entities: [{ roles: ['registrar'], vcardArray: 'garbage' }] })).toEqual({
      expiresAt: null,
      registrar: null,
    });
    expect(parseRdapDomain(null)).toBeNull();
  });
});
