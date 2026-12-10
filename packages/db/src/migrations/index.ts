import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_plans_and_job_state';
import * as m0002 from './0002_auth';
import * as m0003 from './0003_profiles_and_audit';
import * as m0004 from './0004_monitors_and_test_runs';
import * as m0005 from './0005_checks';
import * as m0006 from './0006_incidents_and_alerts';
import * as m0007 from './0007_telegram_links';
import * as m0008 from './0008_rollups';
import * as m0009 from './0009_public';
import * as m0010 from './0010_admin_and_feedback';
import * as m0011 from './0011_more_checks';

// One line per migration, in order. A static list lets esbuild bundle the migrator (section 10.2).
export const migrations: Record<string, Migration> = {
  '0001_plans_and_job_state': m0001,
  '0002_auth': m0002,
  '0003_profiles_and_audit': m0003,
  '0004_monitors_and_test_runs': m0004,
  '0005_checks': m0005,
  '0006_incidents_and_alerts': m0006,
  '0007_telegram_links': m0007,
  '0008_rollups': m0008,
  '0009_public': m0009,
  '0010_admin_and_feedback': m0010,
  '0011_more_checks': m0011,
};
