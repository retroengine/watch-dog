import { stdSerializers } from 'pino';

/**
 * pino's error serializer, minus pg's `detail` ("Failing row contains (...)"), which can quote a whole
 * row, including a check's error message or other user data.
 */
export function serializeError(err: Error): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stdSerializers.err(err) };
  delete out.detail;
  return out;
}
