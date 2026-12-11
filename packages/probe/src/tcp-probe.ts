import net from 'node:net';
import { parseTcpTarget } from '@watchdog/core';
import type { FailureReason } from '@watchdog/shared';
import { classify } from './classify';
import { ProbeError } from './errors';
import { createSafeLookup } from './lookup';
import type { Marks, ProbeDeps } from './types';

export type TcpTimings = { dnsMs: number; connectMs: number; totalMs: number };

export type TcpResult =
  | { ok: true; remoteAddress: string | null; timings: TcpTimings }
  | { ok: false; reason: FailureReason; message: string; code: string | null; timings: Partial<TcpTimings> };

function timingsOf(marks: Marks): Partial<TcpTimings> {
  const dnsDone = marks.dnsEnd ?? marks.start;
  return {
    dnsMs: marks.dnsStart !== undefined && marks.dnsEnd !== undefined ? marks.dnsEnd - marks.dnsStart : 0,
    ...(marks.connect !== undefined && { connectMs: marks.connect - dnsDone }),
    totalMs: (marks.connect ?? performance.now()) - marks.start,
  };
}

/**
 * A TCP port check (section M13 B): can a connection be opened? Validates the target itself (so no caller
 * can skip it), resolves through the safe lookup (any non-public address refuses the name, and the socket
 * connects to exactly the address that was checked), sends nothing, and closes as soon as it connects.
 * One deadline covers DNS and connect. Never throws.
 */
export function probeTcp(host: string, port: number, timeoutMs: number, deps: ProbeDeps): Promise<TcpResult> {
  const marks: Marks = { start: performance.now() };
  let target: { host: string; port: number };
  try {
    target = parseTcpTarget(host, port, deps.policy); // IP literals never reach lookup(): checked here
  } catch (error) {
    const failure = classify(error, marks);
    return Promise.resolve({
      ok: false,
      reason: failure.reason,
      message: failure.message,
      code: null,
      timings: { totalMs: 0 },
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: TcpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const fail = (error: unknown) => {
      const failure = classify(error, marks);
      finish({
        ok: false,
        reason: failure.reason,
        message: failure.message,
        code: failure.code ?? null,
        timings: timingsOf(marks),
      });
    };

    const socket = net.connect({
      host: target.host,
      port: target.port,
      lookup: createSafeLookup(deps.resolver, deps.policy, marks),
    });
    const timer = setTimeout(
      () => fail(new ProbeError('connect_timeout', `No connection within ${Math.round(timeoutMs)} ms`, marks)),
      timeoutMs,
    );
    socket.once('connect', () => {
      marks.connect = performance.now();
      const t = timingsOf(marks);
      finish({
        ok: true,
        remoteAddress: socket.remoteAddress ?? null,
        timings: { dnsMs: t.dnsMs ?? 0, connectMs: t.connectMs ?? 0, totalMs: t.totalMs ?? 0 },
      });
    });
    // `on`, not `once`: a second 'error' with no listener would crash the worker.
    socket.on('error', fail);
  });
}
