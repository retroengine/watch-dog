import type { Db, DB } from '@watchdog/db';
import type { Selectable } from 'kysely';
import type { KeyRing } from '../crypto';
import type { TargetPolicy } from '../targets';

export type MonitorRow = Selectable<DB['monitors']>;

export type MonitorDeps = { db: Db; keys: KeyRing; targetPolicy: TargetPolicy };

/** Checks per minute one host may receive across all users (section M4 step 3). */
export const MAX_CHECKS_PER_MINUTE_PER_HOST = 30;

/** TCP checks may use any port, so they are capped to keep them from being a port scanner (section M13 B). */
export const MAX_TCP_MONITORS = 10;
/** Different ports one user may check on one host. */
export const MAX_TCP_PORTS_PER_HOST = 3;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Malformed ids get the same 404 as someone else's monitor, so ids can't be probed. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
