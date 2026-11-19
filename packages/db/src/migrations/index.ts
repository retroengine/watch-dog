import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_plans_and_job_state';

// One line per migration, in order. A static list lets esbuild bundle the migrator (section 10.2).
export const migrations: Record<string, Migration> = {
  '0001_plans_and_job_state': m0001,
};
