import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

const PARTITION_NAME = /^checks_(\d{4})(\d{2})(\d{2})$/;

export type CheckPartition = { name: string; day: string };

/**
 * The daily partitions of `checks`, oldest first, from PostgreSQL's catalog (section M8 step 6). Only names
 * of our own shape are returned, so nothing else attached to the table can ever be dropped by mistake.
 */
export async function listCheckPartitions(db: Db): Promise<CheckPartition[]> {
  const { rows } = await sql<{ name: string }>`
    SELECT c.relname AS name
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'checks'::regclass
  `.execute(db);
  const out: CheckPartition[] = [];
  for (const { name } of rows) {
    const m = PARTITION_NAME.exec(name);
    if (m) out.push({ name, day: `${m[1]}-${m[2]}-${m[3]}` });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}
