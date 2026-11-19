import { Migrator, type MigrationResult } from 'kysely/migration';
import { createDb } from './create-db';
import { migrations } from './migrations';

/**
 * Applies every pending migration. Kysely runs PostgreSQL migrations in a transaction and takes a lock,
 * so two processes can't migrate at once. Returns what ran; throws if any migration failed.
 */
export async function migrateToLatest(connectionString: string): Promise<MigrationResult[]> {
  const { db } = createDb(connectionString, { max: 1, statementTimeoutMs: 0 });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
    const { error, results } = await migrator.migrateToLatest();
    if (error) throw error;
    return results ?? [];
  } finally {
    await db.destroy();
  }
}
