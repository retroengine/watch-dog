import { describe, expect, it } from 'vitest';
import { transition, type MonitorState, type Settings, type Transition } from './transition';

const settings: Settings = { failureThreshold: 3, recoveryThreshold: 2, retryDelaySeconds: 30, intervalSeconds: 300 };

const fresh = (status: MonitorState['status'] = 'pending'): MonitorState => ({
  status,
  consecutiveFailures: 0,
  consecutiveSuccesses: 0,
  firstFailureAt: null,
  firstSuccessAt: null,
});

const t0 = new Date('2026-12-06T04:30:00.000Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

/** Feeds a sequence like 'FFS' (one check every 10 s) and returns every transition in order. */
function run(sequence: string, start: MonitorState, s: Settings = settings): Transition[] {
  const out: Transition[] = [];
  let state = start;
  [...sequence].forEach((c, i) => {
    const t = transition(state, { ok: c === 'S', at: at(i * 10), counts: true }, s);
    out.push(t);
    state = t.next;
  });
  return out;
}

const last = (ts: Transition[]) => ts[ts.length - 1] as Transition;
const startedAt = (t: Transition | undefined) => (t?.event === 'opened' ? t.incidentStartedAt : undefined);
const resolvedAt = (t: Transition | undefined) => (t?.event === 'resolved' ? t.resolvedAt : undefined);
const events = (ts: Transition[]) => ts.map((t) => t.event).filter((e) => e !== 'none');

describe('transition', () => {
  it('opens an incident after three failures, starting at the first failure', () => {
    const ts = run('FFF', fresh('up'));
    expect(events(ts)).toEqual(['opened']);
    expect(last(ts).event).toBe('opened');
    expect(startedAt(last(ts))).toEqual(at(0));
    expect(last(ts).next.status).toBe('down');
  });

  it('does not open when the failure streak is broken: F S F F', () => {
    const ts = run('FSFF', fresh('up'));
    expect(events(ts)).toEqual([]);
    expect(last(ts).next).toMatchObject({ status: 'up', consecutiveFailures: 2, firstFailureAt: at(20) });
  });

  it('while DOWN, S S resolves at the first S', () => {
    const ts = run('FFFSS', fresh('up'));
    expect(events(ts)).toEqual(['opened', 'resolved']);
    expect(resolvedAt(last(ts))).toEqual(at(30));
    expect(last(ts).next.status).toBe('up');
  });

  it('while DOWN, S F S does not resolve', () => {
    const ts = run('FFFSFS', fresh('up'));
    expect(events(ts)).toEqual(['opened']);
    expect(last(ts).next).toMatchObject({ status: 'down', consecutiveSuccesses: 1, firstSuccessAt: at(50) });
  });

  it('PENDING then S becomes UP with no event', () => {
    const ts = run('S', fresh('pending'));
    expect(events(ts)).toEqual([]);
    expect(last(ts).next.status).toBe('up');
  });

  it('PENDING then three failures opens an incident', () => {
    const ts = run('FFF', fresh('pending'));
    expect(events(ts)).toEqual(['opened']);
    expect(last(ts).next.status).toBe('down');
  });

  it('threshold 1 opens on the first failure, and recovery 1 resolves on the first success', () => {
    const ts = run('FS', fresh('up'), { ...settings, failureThreshold: 1, recoveryThreshold: 1 });
    expect(ts.map((t) => t.event)).toEqual(['opened', 'resolved']);
    expect(startedAt(ts[0])).toEqual(at(0));
    expect(resolvedAt(ts[1])).toEqual(at(10));
  });

  it('ten more failures while DOWN produce no events', () => {
    const ts = run('FFF' + 'F'.repeat(10), fresh('up'));
    expect(events(ts)).toEqual(['opened']);
    expect(last(ts).next).toMatchObject({ status: 'down', consecutiveFailures: 13, firstFailureAt: at(0) });
  });

  it('counts: false changes nothing and schedules a retry', () => {
    const state: MonitorState = { ...fresh('up'), consecutiveFailures: 2, firstFailureAt: at(0) };
    const t = transition(state, { ok: false, at: at(20), counts: false }, settings);
    expect(t).toEqual({ next: state, event: 'none', nextCheck: { delaySeconds: 30, mode: 'retry' } });
  });

  it('retries after failures below the threshold, and while confirming a recovery', () => {
    const ts = run('FF', fresh('up'));
    expect(ts.map((t) => t.nextCheck.mode)).toEqual(['retry', 'retry']);
    const recovering = run('FFFS', fresh('up'));
    expect(last(recovering).nextCheck).toEqual({ delaySeconds: 30, mode: 'retry' });
  });

  it('uses the interval after successes, on opening, and while DOWN', () => {
    expect(last(run('SS', fresh('up'))).nextCheck).toEqual({ delaySeconds: 300, mode: 'interval' });
    expect(last(run('FFF', fresh('up'))).nextCheck.mode).toBe('interval');
    expect(last(run('FFFF', fresh('up'))).nextCheck.mode).toBe('interval');
    expect(last(run('FFFSS', fresh('up'))).nextCheck.mode).toBe('interval');
  });

  it('a success clears the failure streak and a failure clears the success streak', () => {
    const afterS = last(run('FFS', fresh('up'))).next;
    expect(afterS).toMatchObject({ consecutiveFailures: 0, firstFailureAt: null, consecutiveSuccesses: 1 });
    const afterF = last(run('FFFSF', fresh('up'))).next;
    expect(afterF).toMatchObject({ consecutiveSuccesses: 0, firstSuccessAt: null, consecutiveFailures: 1 });
  });

  it('reproduces the worked example of section 4.4: 11 min 10 s from first failure to recovery', () => {
    const ist = (hms: string) => new Date(`2026-12-06T${hms}+05:30`);
    const checks: [string, boolean][] = [
      ['10:00:00', true],
      ['10:05:00', false], // timeout
      ['10:05:40', false], // refused
      ['10:06:10', false], // refused: threshold reached
      ['10:11:10', false],
      ['10:16:10', true],
      ['10:16:40', true], // recovery confirmed
    ];
    let state = fresh('up');
    const ts = checks.map(([time, ok]) => {
      const t = transition(state, { ok, at: ist(time), counts: true }, settings);
      state = t.next;
      return t;
    });
    expect(ts.map((t) => t.event)).toEqual(['none', 'none', 'none', 'opened', 'none', 'none', 'resolved']);
    expect(startedAt(ts[3])).toEqual(ist('10:05:00'));
    expect(resolvedAt(ts[6])).toEqual(ist('10:16:10'));
    const outage = (resolvedAt(ts[6])?.getTime() ?? 0) - (startedAt(ts[3])?.getTime() ?? 0);
    expect(outage).toBe((11 * 60 + 10) * 1000);
    expect(ts.map((t) => t.nextCheck.mode)).toEqual([
      'interval',
      'retry',
      'retry',
      'interval',
      'interval',
      'retry',
      'interval',
    ]);
  });
});
