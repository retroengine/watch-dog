import type { FailureReason, HttpConfig } from '@watchdog/shared';
import { checkHeaderAssertion, checkJsonSchema, keywordRegex } from './assertions';

/** What the rules need from a probe result. The probe's ProbeResult fits this shape. */
export type HttpObservation =
  | {
      ok: true;
      statusCode: number;
      finalUrl: string;
      headers: Record<string, string | string[] | undefined>;
      body: { bytes: Uint8Array; truncated: boolean };
      timings: { totalMs: number };
    }
  | { ok: false; reason: FailureReason; message: string };

export type AssertionResult = { name: string; ok: boolean; message: string };

export type Verdict =
  | { ok: true; slow: boolean; assertions: AssertionResult[] }
  | { ok: false; reason: FailureReason; message: string; assertions: AssertionResult[] };

export function matchesStatus(code: number, matchers: readonly string[]): boolean {
  return matchers.some((m) => {
    if (/^[1-5]xx$/.test(m)) return Math.floor(code / 100) === Number(m[0]);
    const [from, to] = m.split('-').map(Number);
    if (from === undefined || Number.isNaN(from)) return false;
    return to === undefined ? code === from : code >= from && code <= to;
  });
}

/** Decodes with the charset from Content-Type, falling back to UTF-8 when it's missing or unknown. */
export function decodeBody(bytes: Uint8Array, contentType: string | undefined): string {
  const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? '')?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes);
    } catch {
      // unknown label: fall through to UTF-8
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function checkKeyword(text: string, keyword: NonNullable<HttpConfig['keyword']>): AssertionResult {
  let found: boolean;
  if (keyword.regex) {
    try {
      found = keywordRegex(keyword.text, keyword.caseSensitive).test(text); // RE2: linear time
    } catch {
      return { name: 'keyword', ok: false, message: `The pattern "${keyword.text}" can't be run.` };
    }
  } else {
    found = keyword.caseSensitive
      ? text.includes(keyword.text)
      : text.toLowerCase().includes(keyword.text.toLowerCase());
  }
  const what = keyword.regex ? 'pattern' : 'text';
  const ok = keyword.mode === 'present' ? found : !found;
  const message = ok
    ? `The ${what} "${keyword.text}" was ${found ? 'found' : 'not found'}, as expected.`
    : keyword.mode === 'present'
      ? `The ${what} "${keyword.text}" wasn't found.`
      : `The ${what} "${keyword.text}" was found, but must not appear.`;
  return { name: 'keyword', ok, message };
}

/** Safe dot-and-bracket path: `data.items[0].status`. Own keys only, no eval (section 8.10). */
export function getPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  const tokens = path.match(/[^.[\]]+|\[\d+\]/g) ?? [];
  let current: unknown = value;
  for (const raw of tokens) {
    if (raw.startsWith('[')) {
      const index = Number(raw.slice(1, -1));
      if (!Array.isArray(current) || index >= current.length) return { found: false };
      current = current[index];
    } else {
      if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, raw)) {
        return { found: false };
      }
      current = (current as Record<string, unknown>)[raw];
    }
  }
  return { found: true, value: current };
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b) || typeof a !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a))
    return a.length === (b as unknown[]).length && a.every((x, i) => deepEqual(x, (b as unknown[])[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b as object);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b as object, k) && deepEqual((a as never)[k], (b as never)[k]))
  );
}

/** A value for a message: at most 200 characters, and never a throw (deeply nested values can't stringify). */
function show(v: unknown): string {
  if (v === undefined) return 'missing';
  try {
    const s = JSON.stringify(v);
    return s.length > 200 ? `${s.slice(0, 197)}...` : s;
  } catch {
    return '[a value too large to show]';
  }
}

export type JsonAssertion = HttpConfig['jsonAssertions'][number];

export function checkJsonAssertion(json: unknown, a: JsonAssertion): AssertionResult {
  const { found, value } = getPath(json, a.path);
  const fail = (message: string): AssertionResult => ({ name: `json:${a.path}`, ok: false, message });
  const pass = (): AssertionResult => ({
    name: `json:${a.path}`,
    ok: true,
    message: `${a.path} ${a.op} ${show(a.value)}`,
  });
  if (a.op === 'exists') return found ? pass() : fail(`${a.path} doesn't exist.`);
  if (a.op === 'not_exists') return found ? fail(`${a.path} exists but must not.`) : pass();
  if (!found) return fail(`${a.path} doesn't exist.`);
  switch (a.op) {
    case 'eq':
      return deepEqual(value, a.value) ? pass() : fail(`${a.path} was ${show(value)}, expected ${show(a.value)}.`);
    case 'neq':
      return !deepEqual(value, a.value) ? pass() : fail(`${a.path} was ${show(value)}, which it must not be.`);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof value !== 'number' || typeof a.value !== 'number') {
        return fail(`${a.path} was ${show(value)}; ${a.op} needs two numbers.`);
      }
      const ok =
        a.op === 'gt'
          ? value > a.value
          : a.op === 'gte'
            ? value >= a.value
            : a.op === 'lt'
              ? value < a.value
              : value <= a.value;
      return ok ? pass() : fail(`${a.path} was ${value}, expected ${a.op} ${a.value}.`);
    }
    case 'contains':
      if (typeof value === 'string' && typeof a.value === 'string') {
        return value.includes(a.value) ? pass() : fail(`${a.path} doesn't contain ${show(a.value)}.`);
      }
      if (Array.isArray(value)) {
        return value.some((x) => deepEqual(x, a.value)) ? pass() : fail(`${a.path} doesn't contain ${show(a.value)}.`);
      }
      return fail(`${a.path} is ${typeOf(value)}; contains needs a string or an array.`);
    case 'type':
      return typeOf(value) === a.value ? pass() : fail(`${a.path} is ${typeOf(value)}, expected ${show(a.value)}.`);
    case 'length_gt': {
      if ((typeof value !== 'string' && !Array.isArray(value)) || typeof a.value !== 'number') {
        return fail(`${a.path} is ${typeOf(value)}; length_gt needs a string or an array and a number.`);
      }
      return value.length > a.value
        ? pass()
        : fail(`${a.path} has length ${value.length}, expected more than ${a.value}.`);
    }
  }
}

function headerValue(h: string | string[] | undefined): string | undefined {
  return Array.isArray(h) ? h[0] : h;
}

/**
 * Judges a probe result against the monitor's rules (sections M5 step 5 and M13 C). Order, stopping at the
 * first failure: transport → status → final URL → headers → keyword → JSON paths → JSON Schema. A success
 * above the slow threshold is `slow`.
 */
export function evaluateHttp(
  obs: HttpObservation,
  config: HttpConfig,
  options: { slowThresholdMs: number | null },
): Verdict {
  if (!obs.ok) return { ok: false, reason: obs.reason, message: obs.message, assertions: [] };
  const assertions: AssertionResult[] = [];
  const failWith = (reason: FailureReason, a: AssertionResult): Verdict => {
    assertions.push(a);
    return { ok: false, reason, message: a.message, assertions };
  };

  if (!matchesStatus(obs.statusCode, config.expectedStatus)) {
    return failWith('status', {
      name: 'status',
      ok: false,
      message: `Expected ${config.expectedStatus.join(' or ')}, got ${obs.statusCode}.`,
    });
  }
  assertions.push({ name: 'status', ok: true, message: `Status ${obs.statusCode}` });

  if (config.expectFinalUrl !== null) {
    const expected = new URL(config.expectFinalUrl).href;
    if (obs.finalUrl !== expected) {
      return failWith('assertion', {
        name: 'finalUrl',
        ok: false,
        message: `Ended at ${obs.finalUrl}, expected ${expected}.`,
      });
    }
    assertions.push({ name: 'finalUrl', ok: true, message: `Ended at ${expected}` });
  }

  for (const a of config.headerAssertions) {
    const r = checkHeaderAssertion(obs.headers, a);
    if (!r.ok) return failWith('assertion', r);
    assertions.push(r);
  }

  const needsJson = config.jsonAssertions.length > 0 || config.jsonSchema !== null;
  const needsBody = config.keyword !== null || needsJson;
  const text = needsBody ? decodeBody(obs.body.bytes, headerValue(obs.headers['content-type'])) : '';

  if (config.keyword !== null) {
    const k = checkKeyword(text, config.keyword);
    if (!k.ok) return failWith('keyword', k);
    assertions.push(k);
  }

  if (needsJson) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      const why = obs.body.truncated ? 'it was cut off at 1 MB' : 'it is not valid JSON';
      return failWith('json', { name: 'json', ok: false, message: `The response couldn't be read as JSON: ${why}.` });
    }
    for (const a of config.jsonAssertions) {
      const r = checkJsonAssertion(json, a);
      if (!r.ok) return failWith('json', r);
      assertions.push(r);
    }
    if (config.jsonSchema !== null) {
      const r = checkJsonSchema(json, config.jsonSchema);
      if (!r.ok) return failWith('json', r);
      assertions.push(r);
    }
  }

  const slow = options.slowThresholdMs !== null && obs.timings.totalMs > options.slowThresholdMs;
  return { ok: true, slow, assertions };
}
