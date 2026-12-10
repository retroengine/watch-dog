import express, { type Request, type Response, type Router } from 'express';

/** How the fake RDAP server answers for one domain (section M13 E tests). */
export type RdapDomainMode = {
  mode: 'ok' | '429' | '404' | 'no-expiry';
  /** Days from now to the `expiration` event (mode ok). */
  expiresInDays?: number;
  registrar?: string;
  /** Seconds, sent with a 429. */
  retryAfter?: number;
};

export type RdapState = {
  domains: Map<string, RdapDomainMode>;
  /** Requests received, oldest first: "dns.json" or the domain. */
  requests: { path: string; at: number }[];
};

export const newRdapState = (): RdapState => ({ domains: new Map(), requests: [] });

/** TLDs the fake bootstrap lists. Anything else (e.g. `.org`) is "unsupported", as for a TLD without RDAP. */
const FAKE_TLDS = ['in', 'com', 'co.uk'];

/**
 * A fake IANA bootstrap file and RDAP server (RFC 9224, RFC 9083). The bootstrap points back at whichever
 * origin served it, so a test that fetched it over the HTTPS port gets an HTTPS server. Never the real
 * registries.
 */
export function rdapRoutes(state: RdapState): Router {
  const router = express.Router();
  const log = (path: string) => {
    state.requests.push({ path, at: Date.now() });
    if (state.requests.length > 10_000) state.requests.shift();
  };

  router.get('/fake/rdap/dns.json', (req, res) => {
    log('dns.json');
    const base = `${req.protocol}://${req.get('host') ?? 'localhost'}/fake/rdap/`;
    res.json({
      version: '1.0',
      publication: new Date().toISOString(),
      services: [[FAKE_TLDS, [base]]],
    });
  });

  router.get('/fake/rdap/domain/:domain', (req: Request, res: Response) => {
    const domain = String(req.params.domain).toLowerCase();
    log(domain);
    const m = state.domains.get(domain) ?? { mode: 'ok', expiresInDays: 365 };
    if (m.mode === '429') {
      if (m.retryAfter !== undefined) res.setHeader('retry-after', String(m.retryAfter));
      return void res.status(429).json({ errorCode: 429, title: 'Too many requests' });
    }
    if (m.mode === '404') return void res.status(404).json({ errorCode: 404, title: 'Not found' });
    const expires = new Date(Date.now() + (m.expiresInDays ?? 365) * 86_400_000);
    res.type('application/rdap+json').json({
      objectClassName: 'domain',
      ldhName: domain,
      events: [
        { eventAction: 'registration', eventDate: '2015-04-01T00:00:00Z' },
        ...(m.mode === 'no-expiry' ? [] : [{ eventAction: 'expiration', eventDate: expires.toISOString() }]),
      ],
      entities: [
        {
          objectClassName: 'entity',
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['version', {}, 'text', '4.0'],
              ['fn', {}, 'text', m.registrar ?? 'Fake Registrar Ltd'],
            ],
          ],
        },
      ],
    });
  });

  router.post('/control/rdap/:domain', express.json(), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Partial<RdapDomainMode>;
    const modes = ['ok', '429', '404', 'no-expiry'] as const;
    const entry: RdapDomainMode = { mode: modes.find((m) => m === body.mode) ?? 'ok' };
    if (typeof body.expiresInDays === 'number') entry.expiresInDays = body.expiresInDays;
    if (typeof body.registrar === 'string') entry.registrar = body.registrar;
    if (typeof body.retryAfter === 'number') entry.retryAfter = body.retryAfter;
    state.domains.set(String(req.params.domain).toLowerCase(), entry);
    res.json({ domain: req.params.domain, ...entry });
  });

  return router;
}
