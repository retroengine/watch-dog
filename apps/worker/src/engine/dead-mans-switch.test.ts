import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { decidePing, MAX_LOOP_SILENCE_MS, startDeadMansSwitch } from './dead-mans-switch';
import { newStats, type EngineStats } from './types';

const NOW = 1_000_000_000;
const silent = pino({ level: 'silent' });

function stats(overrides: Partial<EngineStats>): EngineStats {
  return { ...newStats(), ...overrides };
}

describe('decidePing', () => {
  it('pings when the loop claimed recently and checks start on time', () => {
    const s = stats({ lastLoopAt: NOW - 1000, lag: [{ at: NOW - 5000, ms: 300 }] });
    expect(decidePing(s, NOW)).toEqual({ ping: true });
  });

  it('pings when nothing was due in the last minute', () => {
    expect(decidePing(stats({ lastLoopAt: NOW - 1000 }), NOW)).toEqual({ ping: true });
  });

  it('withholds the ping before the loop has ever run', () => {
    expect(decidePing(stats({ lastLoopAt: null }), NOW)).toEqual({ ping: false, reason: 'loop_never_ran' });
  });

  it('withholds the ping when the loop has been silent too long', () => {
    const s = stats({ lastLoopAt: NOW - MAX_LOOP_SILENCE_MS - 1 });
    expect(decidePing(s, NOW)).toEqual({ ping: false, reason: 'loop_stalled' });
  });

  it('withholds the ping when the p95 schedule lag of the last minute is too high', () => {
    const lag = Array.from({ length: 20 }, (_, i) => ({ at: NOW - i * 1000, ms: i < 18 ? 200 : 45_000 }));
    expect(decidePing(stats({ lastLoopAt: NOW, lag }), NOW)).toEqual({ ping: false, reason: 'lagging' });
  });

  it('ignores lag samples older than a minute', () => {
    const lag = [{ at: NOW - 61_000, ms: 120_000 }];
    expect(decidePing(stats({ lastLoopAt: NOW, lag }), NOW)).toEqual({ ping: true });
  });
});

describe('startDeadMansSwitch', () => {
  it('pings only while the loop is healthy, and survives a failed ping', async () => {
    let now = NOW;
    const s = stats({ lastLoopAt: NOW });
    const sent: string[] = [];
    const send = async (url: string) => {
      sent.push(url);
      if (sent.length === 1) throw new Error('network down');
    };
    const sw = startDeadMansSwitch({
      url: 'https://hc.example/ping/abc',
      stats: s,
      logger: silent,
      now: () => now,
      send,
    });
    try {
      await sw.tick(); // healthy; the send fails but the switch carries on
      now += MAX_LOOP_SILENCE_MS + 1; // the loop stops claiming
      await sw.tick();
      s.lastLoopAt = now; // and recovers
      await sw.tick();
      expect(sent).toEqual(['https://hc.example/ping/abc', 'https://hc.example/ping/abc']);
    } finally {
      sw.stop();
    }
  });
});
