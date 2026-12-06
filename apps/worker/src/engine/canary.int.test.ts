import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCanaries } from './canary';

let target: MockTarget;
const probe: ProbeDeps = {
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};
const logger = pino({ level: 'silent' });

beforeAll(async () => {
  target = await startMockTarget({ httpsPorts: false });
});
afterAll(() => target.close());

/** Canaries stand in for well-known connectivity-check sites; tests never contact real ones. */
describe('startCanaries', () => {
  it('stays healthy while most canaries answer', async () => {
    const gate = startCanaries({
      urls: [target.url('/ok'), target.url('/ok'), target.url('/status/503')],
      probe,
      logger,
      intervalMs: 3_600_000,
    });
    await gate.round();
    await gate.round();
    expect(gate.isHealthy()).toBe(true);
    gate.stop();
  });

  it('turns unhealthy when most canaries fail, and healthy again once they answer', async () => {
    const setSite = (up: boolean) =>
      fetch(target.url('/control/site/canary'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ up }),
      });
    await setSite(false);
    const url = target.url('/site/canary');
    const gate = startCanaries({ urls: [url, url], probe, logger, intervalMs: 3_600_000 });
    await gate.round();
    await gate.round();
    expect(gate.isHealthy()).toBe(false);

    await setSite(true);
    await gate.round(); // the last two rounds: half failed, half answered
    expect(gate.isHealthy()).toBe(true);
    gate.stop();
  });

  it('with no canaries configured, trusts every result', () => {
    const gate = startCanaries({ urls: [], probe, logger });
    expect(gate.isHealthy()).toBe(true);
    gate.stop();
  });
});
