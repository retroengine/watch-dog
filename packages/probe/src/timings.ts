import type { Marks, Timings } from './types';

/**
 * Phase durations from one hop's marks (section 8.2). `probeStart` is the start of the first hop,
 * so `totalMs` covers every redirect while the other phases describe the final hop.
 */
export function timingsFrom(marks: Marks, probeStart: number): Partial<Timings> {
  const t: Partial<Timings> = {};
  const dnsDone = marks.dnsEnd ?? marks.start;
  t.dnsMs = marks.dnsStart !== undefined && marks.dnsEnd !== undefined ? marks.dnsEnd - marks.dnsStart : 0;
  if (marks.connect !== undefined) t.connectMs = marks.connect - dnsDone;
  if (marks.connect !== undefined) t.tlsMs = marks.tls !== undefined ? marks.tls - marks.connect : null;
  if (marks.headers !== undefined && marks.sent !== undefined) t.serverMs = marks.headers - marks.sent;
  if (marks.headers !== undefined) t.ttfbMs = marks.headers - marks.start;
  if (marks.end !== undefined && marks.headers !== undefined) t.downloadMs = marks.end - marks.headers;
  t.totalMs = (marks.end ?? performance.now()) - probeStart;
  return t;
}

export function completeTimings(marks: Marks, probeStart: number): Timings {
  const t = timingsFrom(marks, probeStart);
  return {
    dnsMs: t.dnsMs ?? 0,
    connectMs: t.connectMs ?? 0,
    tlsMs: t.tlsMs ?? null,
    serverMs: t.serverMs ?? 0,
    ttfbMs: t.ttfbMs ?? 0,
    downloadMs: t.downloadMs ?? 0,
    totalMs: t.totalMs ?? 0,
  };
}
