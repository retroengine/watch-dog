import { HttpConfig } from '@watchdog/shared';
import { describe, expect, it } from 'vitest';
import {
  checkJsonAssertion,
  checkKeyword,
  decodeBody,
  evaluateHttp,
  getPath,
  matchesStatus,
  type HttpObservation,
} from './rules';

const config = (over: Partial<HttpConfig> = {}) => HttpConfig.parse(over);
const ok = (
  over: Partial<Extract<HttpObservation, { ok: true }>> & { text?: string; contentType?: string } = {},
): HttpObservation => ({
  ok: true,
  statusCode: 200,
  finalUrl: 'https://shop.example/',
  headers: { 'content-type': over.contentType ?? 'text/html; charset=utf-8' },
  body: { bytes: Buffer.from(over.text ?? '<p>Add to cart</p>'), truncated: false },
  timings: { totalMs: 120 },
  ...over,
});

describe('matchesStatus', () => {
  it.each([
    [200, ['2xx'], true],
    [299, ['2xx'], true],
    [301, ['2xx'], false],
    [301, ['301'], true],
    [302, ['301'], false],
    [204, ['200-204'], true],
    [205, ['200-204'], false],
    [503, ['2xx', '503'], true],
  ])('%i against %j is %s', (code, matchers, expected) => {
    expect(matchesStatus(code, matchers)).toBe(expected);
  });
});

describe('decodeBody and checkKeyword', () => {
  it('finds a present keyword case-insensitively by default', () => {
    expect(
      checkKeyword('Add To Cart', { text: 'add to cart', mode: 'present', caseSensitive: false, regex: false }).ok,
    ).toBe(true);
  });

  it('respects case-sensitive mode', () => {
    expect(
      checkKeyword('Add To Cart', { text: 'add to cart', mode: 'present', caseSensitive: true, regex: false }).ok,
    ).toBe(false);
  });

  it('fails an absent-mode keyword that appears', () => {
    const r = checkKeyword('Fatal error on line 3', {
      text: 'fatal error',
      mode: 'absent',
      caseSensitive: false,
      regex: false,
    });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('must not appear');
  });

  it('decodes a windows-1252 "café" using the Content-Type charset', () => {
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in windows-1252
    expect(decodeBody(bytes, 'text/html; charset=windows-1252')).toBe('café');
    expect(decodeBody(bytes, 'text/html; charset="Windows-1252"')).toBe('café');
    expect(decodeBody(bytes, 'text/html')).not.toBe('café'); // UTF-8 can't read it
  });

  it('falls back to UTF-8 for an unknown charset label', () => {
    expect(decodeBody(Buffer.from('naïve'), 'text/html; charset=x-made-up')).toBe('naïve');
  });
});

describe('getPath', () => {
  const doc = { data: { items: [{ status: 'up' }, { status: 'down' }], count: 2 }, nil: null };

  it.each([
    ['data.count', 2],
    ['data.items[1].status', 'down'],
    ['data.items[0]', { status: 'up' }],
    ['nil', null],
  ])('finds %s', (path, value) => {
    expect(getPath(doc, path)).toEqual({ found: true, value });
  });

  it.each(['data.missing', 'data.items[5]', 'data.count.deeper', 'nil.x', 'data.items.length'])(
    'does not find %s',
    (path) => {
      expect(getPath(doc, path).found).toBe(false);
    },
  );

  it.each(['__proto__', 'constructor', 'data.__proto__', 'data.constructor.name', 'toString'])(
    'never walks into inherited keys like %s',
    (path) => {
      expect(getPath(doc, path).found).toBe(false);
    },
  );
});

describe('checkJsonAssertion', () => {
  const json = { status: 'ok', n: 5, tags: ['a', 'b'], obj: { x: 1 }, name: 'watchdog', empty: null };
  it.each([
    [{ path: 'status', op: 'eq', value: 'ok' }, true],
    [{ path: 'status', op: 'eq', value: 'degraded' }, false],
    [{ path: 'obj', op: 'eq', value: { x: 1 } }, true],
    [{ path: 'status', op: 'neq', value: 'down' }, true],
    [{ path: 'n', op: 'gt', value: 4 }, true],
    [{ path: 'n', op: 'gt', value: 5 }, false],
    [{ path: 'n', op: 'gte', value: 5 }, true],
    [{ path: 'n', op: 'lt', value: 6 }, true],
    [{ path: 'n', op: 'lte', value: 4 }, false],
    [{ path: 'status', op: 'gt', value: 1 }, false],
    [{ path: 'status', op: 'exists' }, true],
    [{ path: 'nope', op: 'exists' }, false],
    [{ path: 'nope', op: 'not_exists' }, true],
    [{ path: 'status', op: 'not_exists' }, false],
    [{ path: 'name', op: 'contains', value: 'dog' }, true],
    [{ path: 'tags', op: 'contains', value: 'b' }, true],
    [{ path: 'tags', op: 'contains', value: 'c' }, false],
    [{ path: 'n', op: 'contains', value: 5 }, false],
    [{ path: 'tags', op: 'type', value: 'array' }, true],
    [{ path: 'empty', op: 'type', value: 'null' }, true],
    [{ path: 'obj', op: 'type', value: 'object' }, true],
    [{ path: 'n', op: 'type', value: 'string' }, false],
    [{ path: 'tags', op: 'length_gt', value: 1 }, true],
    [{ path: 'name', op: 'length_gt', value: 8 }, false],
  ] as const)('%j → %s', (assertion, expected) => {
    expect(checkJsonAssertion(json, assertion).ok).toBe(expected);
  });

  it('explains a failed eq with the actual value', () => {
    expect(
      checkJsonAssertion({ data: { status: 'degraded' } }, { path: 'data.status', op: 'eq', value: 'ok' }).message,
    ).toBe('data.status was "degraded", expected "ok".');
  });
});

describe('evaluateHttp', () => {
  it('passes a 200 with no extra rules and is not slow without a threshold', () => {
    expect(evaluateHttp(ok(), config(), { slowThresholdMs: null })).toMatchObject({ ok: true, slow: false });
  });

  it('passes the probe failure through unchanged', () => {
    const v = evaluateHttp({ ok: false, reason: 'dns', message: 'no such host' }, config(), { slowThresholdMs: null });
    expect(v).toMatchObject({ ok: false, reason: 'dns', message: 'no such host' });
  });

  it('reports status first: a 500 with a missing keyword fails with status', () => {
    const v = evaluateHttp(
      ok({ statusCode: 500, text: 'oops' }),
      config({ keyword: { text: 'Add to cart', mode: 'present', caseSensitive: false, regex: false } }),
      {
        slowThresholdMs: null,
      },
    );
    expect(v).toMatchObject({ ok: false, reason: 'status', message: 'Expected 2xx, got 500.' });
  });

  it('checks the final URL before the keyword', () => {
    const v = evaluateHttp(
      ok({ finalUrl: 'http://shop.example/', text: 'nothing' }),
      config({
        expectFinalUrl: 'https://shop.example',
        keyword: { text: 'x', mode: 'present', caseSensitive: false, regex: false },
      }),
      { slowThresholdMs: null },
    );
    expect(v).toMatchObject({ ok: false, reason: 'assertion' });
  });

  it('fails a missing keyword with keyword', () => {
    const v = evaluateHttp(
      ok({ text: 'sold out' }),
      config({ keyword: { text: 'Add to cart', mode: 'present', caseSensitive: false, regex: false } }),
      {
        slowThresholdMs: null,
      },
    );
    expect(v).toMatchObject({ ok: false, reason: 'keyword' });
  });

  it('fails a body that is not JSON with json, and a failed assertion with json', () => {
    const rules = config({ jsonAssertions: [{ path: 'status', op: 'eq', value: 'ok' }] });
    expect(evaluateHttp(ok({ text: '{"status": ' }), rules, { slowThresholdMs: null })).toMatchObject({
      ok: false,
      reason: 'json',
    });
    expect(evaluateHttp(ok({ text: '{"status":"down"}' }), rules, { slowThresholdMs: null })).toMatchObject({
      ok: false,
      reason: 'json',
      message: 'status was "down", expected "ok".',
    });
    expect(evaluateHttp(ok({ text: '{"status":"ok"}' }), rules, { slowThresholdMs: null }).ok).toBe(true);
  });

  it('marks a success above the slow threshold as slow, still ok', () => {
    expect(evaluateHttp(ok({ timings: { totalMs: 900 } }), config(), { slowThresholdMs: 500 })).toMatchObject({
      ok: true,
      slow: true,
    });
    expect(evaluateHttp(ok({ timings: { totalMs: 400 } }), config(), { slowThresholdMs: 500 })).toMatchObject({
      ok: true,
      slow: false,
    });
  });
});
