import http, { type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import { readBody } from './body';
import { classify } from './classify';
import { ProbeError } from './errors';
import { createSafeLookup } from './lookup';
import type { BodySample, HttpMethod, Marks, ProbeDeps, TlsInfo } from './types';

export type OnceInput = {
  url: URL;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | undefined;
  /** performance.now() value shared by every hop of one check. */
  deadline: number;
  totalTimeoutMs: number;
};

export type OnceResult = {
  statusCode: number;
  headers: IncomingHttpHeaders;
  httpVersion: string;
  body: BodySample;
  marks: Marks;
};

/** One timed HTTP(S) request on a fresh connection (section M1 step 5). Rejects with a ProbeError. */
export function sendOnce(input: OnceInput, deps: ProbeDeps): Promise<OnceResult> {
  return new Promise((resolve, reject) => {
    const marks: Marks = { start: performance.now() };
    const remaining = input.deadline - marks.start;
    if (remaining <= 0) {
      reject(new ProbeError('timeout', 'No time left before the deadline', marks));
      return;
    }

    let settled = false;
    // Once the deadline fires, it wins over whatever error destroying the socket causes (e.g. ECONNRESET).
    let deadlineError: ProbeError | undefined;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(deadlineError ?? classify(error, marks));
    };

    const isHttps = input.url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const req = transport.request(input.url, {
      method: input.method,
      headers: {
        'user-agent': deps.userAgent,
        'accept-encoding': 'gzip, deflate, br',
        ...withoutControlHeaders(input.headers),
        connection: 'close',
      },
      agent: false, // a fresh connection every time, so every phase is measured
      lookup: createSafeLookup(deps.resolver, deps.policy, marks),
      ca: deps.extraCa, // tests only; undefined in production
      rejectUnauthorized: true, // never turn this off
      maxHeaderSize: 32 * 1024,
    });

    const timer = setTimeout(() => {
      const connected = isHttps ? marks.tls !== undefined : marks.connect !== undefined;
      deadlineError = new ProbeError(
        connected ? 'timeout' : 'connect_timeout',
        `No complete response within ${Math.round(input.totalTimeoutMs)} ms`,
        marks,
      );
      req.destroy(deadlineError);
      // Settle here too: if Node already destroyed the request (e.g. after a 101 upgrade),
      // destroy() emits nothing and the deadline would never end the check.
      fail(deadlineError);
    }, remaining);

    let gotResponse = false;
    req.on('socket', (socket) => {
      socket.once('connect', () => {
        marks.connect = performance.now();
        marks.remoteAddress = socket.remoteAddress;
      });
      socket.once('secureConnect', () => {
        marks.tls = performance.now();
        marks.tlsInfo = readTlsInfo(socket as TLSSocket);
      });
    });
    req.once('finish', () => {
      marks.sent = performance.now();
    });
    // A 101 Switching Protocols never emits 'response'; treat it as an invalid answer.
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      fail(new ProbeError('protocol', 'The server switched protocols instead of answering', marks));
    });
    // Backstop: the connection closed without a response and without an error event.
    req.once('close', () => {
      if (!gotResponse) fail(new ProbeError('reset', 'The connection closed before a response', marks));
    });
    req.once('response', (res: IncomingMessage) => {
      gotResponse = true;
      marks.headers = performance.now();
      res.on('error', () => {}); // errors surface through readBody; never let one escape as uncaught
      readBody(res, deps.maxBodyBytes).then((body) => {
        if (settled) return;
        settled = true;
        marks.end = performance.now();
        clearTimeout(timer);
        resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, httpVersion: res.httpVersion, body, marks });
      }, fail);
    });
    // `on`, not `once`: a second 'error' with no listener would crash the worker.
    req.on('error', fail);
    req.end(input.body);
  });
}

// Headers that change how the request is framed or routed. A user setting them could smuggle a second
// request (Content-Length, Transfer-Encoding), redirect TLS verification (Host) or reach a proxy.
const CONTROL_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'te',
  'trailer',
  'upgrade',
  'expect',
]);

export function withoutControlHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => {
      const lower = name.toLowerCase();
      return !CONTROL_HEADERS.has(lower) && !lower.startsWith('proxy-');
    }),
  );
}

// Runs inside a socket listener, where a throw would be uncaught; certificate details are best effort.
function readTlsInfo(socket: TLSSocket): TlsInfo | undefined {
  try {
    const cert = socket.getPeerCertificate();
    if (!cert || Object.keys(cert).length === 0) return undefined;
    return {
      protocol: socket.getProtocol(),
      validFrom: new Date(cert.valid_from).toISOString(),
      validTo: new Date(cert.valid_to).toISOString(),
      issuer: Object.entries(cert.issuer ?? {})
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(', '),
      subjectAltName: cert.subjectaltname ?? '',
      fingerprint256: cert.fingerprint256,
    };
  } catch {
    return undefined;
  }
}
