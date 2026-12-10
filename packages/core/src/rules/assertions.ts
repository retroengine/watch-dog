import { createHash } from 'node:crypto';
import type { HeaderAssertion } from '@watchdog/shared';
import { Ajv, type ValidateFunction } from 'ajv';
import RE2 from 're2';
import type { AssertionResult } from './rules';

/**
 * Users' schemas and patterns run on RE2, which matches in linear time: a pattern like `(a+)+$` can't hang
 * the worker the way it would on JavaScript's backtracking engine (section M13 C). Strict mode refuses
 * unknown keywords (a typo would otherwise pass everything). Its other checks are off, because real-world
 * schemas are valid without them: `pattern` or `minimum` without a `type` (strictTypes), `required` naming
 * a property that `properties` doesn't describe (strictRequired), open-ended tuples (strictTuples).
 * Formats aren't validated (no format plugin).
 * Remote `$ref`s are never fetched: compile() fails on them.
 */
const ajv = new Ajv({
  allErrors: false,
  strict: true,
  strictTypes: false,
  strictTuples: false,
  strictRequired: false,
  validateFormats: false,
  code: { regExp: RE2 as never },
});

const MAX_CACHED = 500;
/** Compiled validators by a hash of the schema; compiling is far slower than validating. */
const compiled = new Map<string, ValidateFunction>();

function compileCached(schema: Record<string, unknown>): ValidateFunction {
  const key = createHash('sha256').update(JSON.stringify(schema)).digest('base64url');
  const hit = compiled.get(key);
  if (hit) {
    compiled.delete(key); // move to the newest end
    compiled.set(key, hit);
    return hit;
  }
  const validate = ajv.compile(schema);
  // Ajv keeps compiled schemas by their $id; a user's $id must not stick to this shared instance.
  ajv.removeSchema(schema);
  compiled.set(key, validate);
  if (compiled.size > MAX_CACHED) compiled.delete(compiled.keys().next().value as string);
  return validate;
}

/** Why a JSON Schema can't be used, or null. The API calls this before saving (section M13 C). */
export function jsonSchemaProblem(schema: Record<string, unknown>): string | null {
  try {
    compileCached(schema);
    return null;
  } catch (error) {
    return `The JSON Schema is invalid: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`;
  }
}

export function checkJsonSchema(json: unknown, schema: Record<string, unknown>): AssertionResult {
  let validate: ValidateFunction;
  try {
    validate = compileCached(schema);
  } catch {
    return { name: 'jsonSchema', ok: false, message: 'The saved JSON Schema can no longer be compiled.' };
  }
  if (validate(json)) return { name: 'jsonSchema', ok: true, message: 'The response matches the JSON Schema' };
  const errors = (validate.errors ?? [])
    .slice(0, 3)
    .map((e) => `${e.instancePath || '(root)'} ${e.message ?? 'is invalid'}`);
  return {
    name: 'jsonSchema',
    ok: false,
    message: `The response doesn't match the JSON Schema: ${errors.join('; ') || 'invalid'}.`,
  };
}

/** An RE2 regular expression for a keyword; throws SyntaxError for patterns RE2 can't run. */
export function keywordRegex(pattern: string, caseSensitive: boolean): RE2 {
  return new RE2(pattern, caseSensitive ? '' : 'i');
}

/** Why a keyword pattern can't be used, or null (RE2 has no backreferences or lookarounds). */
export function keywordRegexProblem(pattern: string): string | null {
  try {
    keywordRegex(pattern, true);
    return null;
  } catch (error) {
    const why = error instanceof Error ? error.message : 'unknown error';
    return `Not a pattern Watchdog can run (${why}). Backreferences and lookarounds aren't supported.`;
  }
}

function headerText(h: string | string[] | undefined): string | undefined {
  return Array.isArray(h) ? h.join(', ') : h;
}

/** One response-header check. Node lower-cases header names, so the comparison is case-insensitive. */
export function checkHeaderAssertion(
  headers: Record<string, string | string[] | undefined>,
  a: HeaderAssertion,
): AssertionResult {
  const name = a.name.toLowerCase();
  const value = headerText(headers[name]);
  const result = (ok: boolean, message: string): AssertionResult => ({ name: `header:${name}`, ok, message });
  const shown = (v: string) => (v.length > 100 ? `${v.slice(0, 97)}...` : v);
  switch (a.op) {
    case 'exists':
      return value !== undefined
        ? result(true, `${a.name} is present`)
        : result(false, `The ${a.name} header is missing.`);
    case 'not_exists':
      return value === undefined
        ? result(true, `${a.name} is absent`)
        : result(false, `The ${a.name} header is present but must not be.`);
    case 'equals':
      if (value === undefined) return result(false, `The ${a.name} header is missing.`);
      return value === a.value
        ? result(true, `${a.name} is "${shown(value)}"`)
        : result(false, `${a.name} was "${shown(value)}", expected "${shown(a.value ?? '')}".`);
    case 'contains':
      if (value === undefined) return result(false, `The ${a.name} header is missing.`);
      return value.includes(a.value ?? '')
        ? result(true, `${a.name} contains "${shown(a.value ?? '')}"`)
        : result(false, `${a.name} was "${shown(value)}", which doesn't contain "${shown(a.value ?? '')}".`);
  }
}
