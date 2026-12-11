import { gzipSync } from 'node:zlib';
import express, { type Request, type Response } from 'express';
import { providerRoutes, type ProviderState } from './providers';
import { rdapRoutes, type RdapState } from './rdap';

export type MockState = {
  /** Requests being handled right now, and the most at once since the last reset. */
  inFlight: { now: number; peak: number };
  /** Host and port of the second origin, for /redirect-cross-origin. */
  secondOrigin: () => string;
  sites: Map<string, boolean>;
  flakyCounters: Map<string, number>;
  /** Fake alert providers (section 14.3). */
  providers: ProviderState;
  /** Fake RDAP bootstrap and server (section M13 E). */
  rdap: RdapState;
};

/**
 * Response header sets for the security-headers grade (section M13 D). `strong` earns every point (A);
 * `none` sends nothing extra (F); `mixed` scores exactly 60 (C): it loses the CSP (report-only), cookies
 * (one without SameSite) and versions (Apache/2.4.41).
 */
const SECURITY_PROFILES: Record<string, [string, string | string[]][]> = {
  strong: [
    ['strict-transport-security', 'max-age=31536000; includeSubDomains'],
    ['content-security-policy', "default-src 'self'; frame-ancestors 'none'"],
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'strict-origin-when-cross-origin'],
    ['permissions-policy', 'camera=(), microphone=()'],
    ['set-cookie', ['sid=1; Secure; HttpOnly; SameSite=Lax', 'theme=dark; Secure; SameSite=Strict']],
    ['server', 'nginx'],
  ],
  none: [],
  mixed: [
    ['strict-transport-security', 'max-age=31536000'],
    ['content-security-policy-report-only', "default-src 'self'"],
    ['x-frame-options', 'DENY'],
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'no-referrer'],
    ['permissions-policy', 'geolocation=()'],
    ['set-cookie', 'sid=1; Secure; HttpOnly'],
    ['server', 'Apache/2.4.41 (Ubuntu)'],
  ],
};

const JSON_FIXTURES: Record<string, string> = {
  ok: JSON.stringify({ status: 'ok', data: { items: [{ status: 'up', count: 3 }] } }),
  degraded: JSON.stringify({ status: 'degraded', data: { items: [] } }),
  invalid: '{"status": "ok", "data": ',
};

let bomb: Buffer | undefined;
/**
 * About 1 MB on the wire that expands to about 1 GB. Gzip allows several members back to back and
 * Node's gunzip decodes them in sequence, so one ~1 KB member (1 MB of zeros) repeated 1024 times
 * builds in milliseconds.
 */
function gzipBomb(): Buffer {
  bomb ??= Buffer.concat(Array.from({ length: 1024 }, () => member));
  return bomb;
}
const member = gzipSync(Buffer.alloc(1024 * 1024), { level: 9 });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The fake websites and fake alert providers of section 14.3. */
export function createMockApp(state: MockState) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    state.inFlight.now++;
    state.inFlight.peak = Math.max(state.inFlight.peak, state.inFlight.now);
    res.on('close', () => state.inFlight.now--);
    next();
  });
  // Before the JSON parser: fake providers keep the raw body, so signatures can be verified.
  app.use(providerRoutes(state.providers));
  app.use(rdapRoutes(state.rdap));
  app.use(express.json());

  app.get('/security-headers/:profile', (req, res) => {
    const profile = SECURITY_PROFILES[req.params.profile];
    if (!profile) return void res.status(404).send('no such profile');
    for (const [name, value] of profile) res.setHeader(name, value);
    res.type('text/html').send('<!doctype html><title>profile</title>');
  });

  // Redirects HTTPS visitors to plain HTTP: the grade treats that as no HTTPS.
  app.get('/downgrade', (req, res) => {
    res.redirect(302, `http://${state.secondOrigin()}/security-headers/strong`);
  });

  app.get('/ok', (_req, res) => {
    res.type('text/plain').send('ok');
  });

  // A server that refuses HEAD, to test the HEAD-to-GET fallback. Defined before GET, which Express
  // would otherwise also use for HEAD.
  app.head('/no-head', (_req, res) => {
    res.status(405).end();
  });
  app.get('/no-head', (_req, res) => {
    res.type('text/plain').send('get only');
  });

  app.get('/status/:code', (req, res) => {
    const code = Number(req.params.code);
    res.status(code >= 100 && code <= 599 ? code : 400).send(`status ${code}`);
  });

  app.get('/slow/:ms', async (req, res) => {
    await sleep(Math.min(Number(req.params.ms) || 0, 60_000));
    res.type('text/plain').send('slow ok');
  });

  app.get('/hang', () => {
    // Never respond. The socket stays open until the client gives up.
  });

  app.get('/trickle', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.flushHeaders();
    const timer = setInterval(() => res.write('.'), 2000);
    res.on('close', () => clearInterval(timer));
  });

  app.get('/redirect/:n', (req, res) => {
    const n = Number(req.params.n) || 0;
    res.redirect(302, n > 1 ? `/redirect/${n - 1}` : '/ok');
  });

  app.get('/redirect-loop', (_req, res) => {
    res.redirect(302, '/redirect-loop');
  });

  // Any method, so a POST can be redirected with 303 and must come back as a GET.
  app.all('/redirect-to', (req, res) => {
    const url = typeof req.query.url === 'string' ? req.query.url : '/ok';
    const status = Number(req.query.status) || 302;
    res.redirect(status, url);
  });

  app.get('/redirect-cross-origin', (_req, res) => {
    res.redirect(302, `http://${state.secondOrigin()}/headers`);
  });

  app.all('/headers', (req, res) => {
    res.json({ method: req.method, headers: req.headers });
  });

  app.get('/big/:mb', (req, res) => {
    let remaining = Math.min(Number(req.params.mb) || 1, 1024) * 1024 * 1024;
    const chunk = Buffer.alloc(64 * 1024, 'a');
    res.writeHead(200, { 'content-type': 'text/plain' });
    const pump = () => {
      while (remaining > 0 && !res.destroyed) {
        remaining -= chunk.length;
        if (!res.write(chunk)) return void res.once('drain', pump);
      }
      if (!res.destroyed) res.end();
    };
    pump();
  });

  app.get('/gzip-bomb', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.end(gzipBomb());
  });

  // Deeply nested JSON: [[[...]]], to test that rules never crash on pathological bodies.
  app.get('/deep-json', (req, res) => {
    const depth = Math.min(Number(req.query.depth) || 100_000, 500_000);
    res.type('application/json').send('['.repeat(depth) + ']'.repeat(depth));
  });

  // Echoes one request header's value after `pad` bytes of padding (tests redaction at the preview cut).
  app.get('/echo-header', (req, res) => {
    const name = String(req.query.name ?? '').toLowerCase();
    const pad = Math.min(Number(req.query.pad) || 0, 100_000);
    res.type('text/plain').send('x'.repeat(pad) + String(req.headers[name] ?? ''));
  });

  app.get('/keyword', (req, res) => {
    const text = typeof req.query.text === 'string' ? req.query.text : 'hello';
    const charset = req.query.charset === 'windows-1252' ? 'windows-1252' : 'utf-8';
    const html = `<!doctype html><html><body><p>${escapeHtml(text)}</p></body></html>`;
    res.setHeader('content-type', `text/html; charset=${charset}`);
    res.end(charset === 'windows-1252' ? Buffer.from(html, 'latin1') : Buffer.from(html, 'utf8'));
  });

  app.get('/json/:name', (req, res) => {
    const body = JSON_FIXTURES[req.params.name];
    if (body === undefined) return void res.status(404).json({ error: 'no such fixture' });
    res.type('application/json').send(body);
  });

  app.get('/flaky', (req, res) => {
    const every = Math.max(Number(req.query.every) || 3, 1);
    const key = String(req.query.key ?? 'default');
    const count = (state.flakyCounters.get(key) ?? 0) + 1;
    state.flakyCounters.set(key, count);
    if (count % every === 0) res.status(503).send('flaky failure');
    else res.send('flaky ok');
  });

  app.get('/site/:name', (req, res) => {
    const up = state.sites.get(req.params.name) ?? true;
    res.status(up ? 200 : 503).send(up ? `${req.params.name} is up` : `${req.params.name} is down`);
  });

  app.post('/control/site/:name', (req: Request, res: Response) => {
    // {"up": false} or {"state": "down"} (the form section M9's "Try it yourself" uses).
    const body: unknown = req.body;
    const up =
      typeof body !== 'object' || body === null
        ? true
        : 'state' in body
          ? body.state !== 'down'
          : 'up' in body
            ? Boolean(body.up)
            : true;
    state.sites.set(req.params.name as string, up);
    res.json({ name: req.params.name, up });
  });

  app.get('/latency', async (req, res) => {
    const median = Number(req.query.median) || 50;
    const p99 = Number(req.query.p99) || median * 4;
    const ms = Math.random() < 0.01 ? p99 : median * (0.5 + Math.random());
    await sleep(Math.min(ms, 60_000));
    res.send('ok');
  });

  return app;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
