import { HttpConfig } from '@watchdog/shared';
import { describe, expect, it } from 'vitest';
import { assertHttpRules } from '../monitors/service';
import {
  checkHeaderAssertion,
  checkJsonSchema,
  jsonSchemaProblem,
  keywordRegex,
  keywordRegexProblem,
} from './assertions';
import { evaluateHttp, type HttpObservation } from './rules';

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'set-cookie': ['a=1', 'b=2'],
};

const response = (body: string): HttpObservation => ({
  ok: true,
  statusCode: 200,
  headers,
  finalUrl: 'https://api.example/health',
  body: { bytes: Buffer.from(body), truncated: false },
  timings: { totalMs: 120 },
});

describe('header assertions', () => {
  it('equals compares the whole value, with the name in any case', () => {
    expect(checkHeaderAssertion(headers, { name: 'Cache-Control', op: 'equals', value: 'no-store' }).ok).toBe(true);
    const r = checkHeaderAssertion(headers, { name: 'cache-control', op: 'equals', value: 'no-cache' });
    expect(r).toMatchObject({ ok: false, message: 'cache-control was "no-store", expected "no-cache".' });
  });

  it('contains looks for a substring, and fails on a missing header', () => {
    expect(checkHeaderAssertion(headers, { name: 'content-type', op: 'contains', value: 'json' }).ok).toBe(true);
    expect(checkHeaderAssertion(headers, { name: 'content-type', op: 'contains', value: 'xml' }).ok).toBe(false);
    expect(checkHeaderAssertion(headers, { name: 'x-missing', op: 'contains', value: 'a' }).message).toBe(
      'The x-missing header is missing.',
    );
  });

  it('exists and not_exists check presence only; repeated headers are joined', () => {
    expect(checkHeaderAssertion(headers, { name: 'Set-Cookie', op: 'exists', value: null }).ok).toBe(true);
    expect(checkHeaderAssertion(headers, { name: 'set-cookie', op: 'contains', value: 'b=2' }).ok).toBe(true);
    expect(checkHeaderAssertion(headers, { name: 'x-powered-by', op: 'not_exists', value: null }).ok).toBe(true);
    expect(checkHeaderAssertion(headers, { name: 'cache-control', op: 'not_exists', value: null }).ok).toBe(false);
    expect(checkHeaderAssertion(headers, { name: 'x-request-id', op: 'exists', value: null }).ok).toBe(false);
  });

  it('fails a check with reason "assertion" before the keyword and JSON rules run', () => {
    const config = HttpConfig.parse({
      headerAssertions: [{ name: 'content-type', op: 'contains', value: 'text/html' }],
      keyword: { text: 'nowhere', mode: 'present', caseSensitive: false },
    });
    const v = evaluateHttp(response('{}'), config, { slowThresholdMs: null });
    expect(v).toMatchObject({ ok: false, reason: 'assertion' });
    expect(v.assertions.map((a) => a.name)).toEqual(['status', 'header:content-type']);
  });
});

describe('JSON Schema', () => {
  const schema = {
    type: 'object',
    required: ['status', 'data'],
    properties: {
      status: { enum: ['ok'] },
      data: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', required: ['id'] } } } },
    },
  };

  it('passes a response of the right shape', () => {
    expect(checkJsonSchema({ status: 'ok', data: { items: [{ id: 1 }] } }, schema).ok).toBe(true);
  });

  it('fails a response of the wrong shape, naming the path of the problem', () => {
    const r = checkJsonSchema({ status: 'ok', data: { items: [{ id: 1 }, { name: 'x' }] } }, schema);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("/data/items/1 must have required property 'id'");
    const root = checkJsonSchema({ status: 'degraded', data: {} }, schema);
    expect(root.message).toContain('/status must be equal to one of the allowed values');
  });

  it('fails the check with reason "json" through evaluateHttp', () => {
    const config = HttpConfig.parse({ jsonSchema: schema });
    const v = evaluateHttp(response('{"status":"degraded","data":{}}'), config, { slowThresholdMs: null });
    expect(v).toMatchObject({ ok: false, reason: 'json' });
    expect(evaluateHttp(response('{"status":"ok","data":{}}'), config, { slowThresholdMs: null }).ok).toBe(true);
  });

  it('rejects an invalid schema when saving, with a clear message', () => {
    expect(jsonSchemaProblem({ type: 'nonsense' })).toMatch(/^The JSON Schema is invalid/);
    expect(jsonSchemaProblem({ type: 'object', requird: ['a'] })).toMatch(/unknown keyword/); // a typo, caught by strict mode
    expect(jsonSchemaProblem({ $ref: 'https://schemas.example/remote.json' })).toMatch(/invalid/); // never fetched
    expect(() => assertHttpRules(HttpConfig.parse({ jsonSchema: { type: 'nonsense' } }))).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED', fields: { 'config.jsonSchema': [expect.any(String)] } }),
    );
  });

  it("doesn't let one schema's $id stick to the shared validator", () => {
    const withId = { $id: 'https://schemas.example/a.json', type: 'string' };
    expect(jsonSchemaProblem(withId)).toBeNull();
    expect(jsonSchemaProblem({ ...withId, type: 'number' })).toBeNull(); // same $id, different schema
  });
});

describe('regex keywords on RE2', () => {
  const evil = `${'a'.repeat(50_000)}b`;

  it('runs (a+)+$ against 50,000 a’s and a b in well under 100 ms', () => {
    const re = keywordRegex('(a+)+$', true);
    const started = performance.now();
    expect(re.test(evil)).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('runs a JSON Schema pattern on RE2 too', () => {
    const started = performance.now();
    const r = checkJsonSchema(evil, { type: 'string', pattern: '^(a+)+$' });
    expect(r.ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('matches case-insensitively unless asked not to, through evaluateHttp', () => {
    expect(keywordRegex('status: (ok|up)', false).test('STATUS: OK')).toBe(true);
    const config = HttpConfig.parse({ keyword: { text: 'version \\d+\\.\\d+', mode: 'present', regex: true } });
    expect(evaluateHttp(response('running version 2.14'), config, { slowThresholdMs: null }).ok).toBe(true);
    expect(evaluateHttp(response('running version two'), config, { slowThresholdMs: null })).toMatchObject({
      ok: false,
      reason: 'keyword',
    });
  });

  it('refuses backreferences and lookarounds when saving', () => {
    expect(keywordRegexProblem('(a)\\1')).toMatch(/Backreferences and lookarounds/);
    expect(keywordRegexProblem('foo(?=bar)')).toMatch(/Backreferences and lookarounds/);
    expect(keywordRegexProblem('^ok$')).toBeNull();
    expect(() =>
      assertHttpRules(HttpConfig.parse({ keyword: { text: '(?<=a)b', mode: 'present', regex: true } })),
    ).toThrow(expect.objectContaining({ fields: { 'config.keyword.text': [expect.any(String)] } }));
  });
});
