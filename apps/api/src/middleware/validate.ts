import { AppError } from '@watchdog/shared';
import { z } from 'zod';

/** Parses untrusted input with a shared Zod schema, or throws VALIDATION_FAILED with per-field messages. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const fields = z.flattenError(result.error).fieldErrors as Record<string, string[]>;
    throw new AppError('VALIDATION_FAILED', 'Some fields are invalid', fields);
  }
  return result.data;
}
