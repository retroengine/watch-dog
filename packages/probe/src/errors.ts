import type { FailureReason } from '@watchdog/shared';
import type { Marks } from './types';

/** A classified probe failure. Thrown inside the probe, turned into a ProbeFailure by probeHttp(). */
export class ProbeError extends Error {
  override name = 'ProbeError';
  readonly reason: FailureReason;
  readonly marks: Marks | undefined;
  readonly code: string | undefined;

  constructor(reason: FailureReason, message: string, marks?: Marks, code?: string) {
    super(message);
    this.reason = reason;
    this.marks = marks;
    this.code = code;
  }
}
