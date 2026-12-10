import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { createMockApp, type MockState } from './app';
import { createTestCertificates } from './certs';
import { newProviderState, type InboxEntry, type ProviderMode } from './providers';
import { newRdapState, type RdapDomainMode } from './rdap';

export type MockTargetOptions = {
  host?: string;
  /** 0 picks a free port (tests). Development uses 4000, 4001 and 4443 to 4446. */
  httpPort?: number;
  secondPort?: number;
  httpsPorts?: { good: number; expired: number; wrongHost: number; selfSigned: number } | false;
};

export type MockTarget = {
  host: string;
  httpPort: number;
  secondPort: number;
  httpsPorts: { good: number; expired: number; wrongHost: number; selfSigned: number } | null;
  caPem: string | null;
  url: (path: string) => string;
  /** TCP connections accepted on every port since start (the SSRF suite asserts this stays 0). */
  connectionCount: () => number;
  /** The most requests handled at once since the last reset. */
  peakInFlight: () => number;
  resetPeakInFlight: () => void;
  /** Requests seen per method and path, e.g. "HEAD /no-head". */
  requests: () => string[];
  /** Messages the fake providers received, oldest first. */
  inbox: (provider?: InboxEntry['provider']) => InboxEntry[];
  clearInbox: () => void;
  /** Makes a fake provider fail (or recover); `times` limits it to the next N requests. */
  setProvider: (name: string, mode: ProviderMode) => void;
  /** A message to the fake Telegram bot, as if a user sent it. */
  telegramUpdate: (chatId: number, text: string) => void;
  /** getUpdates calls so far, how many are waiting now, and how many were refused as a second poller. */
  telegramStats: () => { polls: number; polling: number; conflicts: number };
  /** How the fake RDAP server answers for a domain (default: ok, expiring in a year). */
  setRdapDomain: (domain: string, mode: RdapDomainMode) => void;
  /** Requests the fake RDAP service received: "dns.json" or a domain, with the time (ms since epoch). */
  rdapRequests: () => { path: string; at: number }[];
  close: () => Promise<void>;
};

export async function startMockTarget(options: MockTargetOptions = {}): Promise<MockTarget> {
  const host = options.host ?? '127.0.0.1';
  let connections = 0;
  const servers: http.Server[] = [];
  let secondPort = 0;
  const state: MockState = {
    secondOrigin: () => `${host.includes(':') ? `[${host}]` : host}:${secondPort}`,
    sites: new Map(),
    flakyCounters: new Map(),
    inFlight: { now: 0, peak: 0 },
    providers: newProviderState(),
    rdap: newRdapState(),
  };
  const seen: string[] = [];
  const app = createMockApp(state);
  const recorder = (req: http.IncomingMessage) => {
    seen.push(`${req.method} ${(req.url ?? '').split('?')[0]}`);
    if (seen.length > 10_000) seen.shift();
  };

  const listen = async (server: http.Server, port: number): Promise<number> => {
    server.on('connection', () => connections++);
    server.on('request', recorder);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    return (server.address() as AddressInfo).port;
  };

  const httpPort = await listen(http.createServer(app), options.httpPort ?? 0);
  secondPort = await listen(http.createServer(app), options.secondPort ?? 0);

  let httpsPorts: MockTarget['httpsPorts'] = null;
  let caPem: string | null = null;
  if (options.httpsPorts !== false) {
    const certs = createTestCertificates();
    caPem = certs.caPem;
    const want = options.httpsPorts ?? { good: 0, expired: 0, wrongHost: 0, selfSigned: 0 };
    httpsPorts = {
      good: await listen(https.createServer(certs.good, app), want.good),
      expired: await listen(https.createServer(certs.expired, app), want.expired),
      wrongHost: await listen(https.createServer(certs.wrongHost, app), want.wrongHost),
      selfSigned: await listen(https.createServer(certs.selfSigned, app), want.selfSigned),
    };
  }

  const base = `http://${host.includes(':') ? `[${host}]` : host}:${httpPort}`;
  return {
    host,
    httpPort,
    secondPort,
    httpsPorts,
    caPem,
    url: (path) => `${base}${path}`,
    connectionCount: () => connections,
    peakInFlight: () => state.inFlight.peak,
    resetPeakInFlight: () => {
      state.inFlight.peak = state.inFlight.now;
    },
    requests: () => [...seen],
    inbox: (provider) => state.providers.inbox.filter((e) => !provider || e.provider === provider),
    clearInbox: () => {
      state.providers.inbox.length = 0;
    },
    setProvider: (name, mode) => {
      state.providers.modes.set(name, { ...mode });
    },
    telegramUpdate: (chatId, text) => {
      const tg = state.providers.telegram;
      tg.updates.push({
        update_id: tg.nextId++,
        message: { message_id: tg.nextId, chat: { id: chatId }, text, date: Math.floor(Date.now() / 1000) },
      });
      tg.pushed.emit('update');
    },
    setRdapDomain: (domain, mode) => {
      state.rdap.domains.set(domain.toLowerCase(), { ...mode });
    },
    rdapRequests: () => [...state.rdap.requests],
    telegramStats: () => ({
      polls: state.providers.telegram.polls,
      polling: state.providers.telegram.polling.size,
      conflicts: state.providers.telegram.conflicts,
    }),
    close: async () => {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
              server.closeAllConnections(); // /hang and /trickle keep sockets open
            }),
        ),
      );
    },
  };
}
