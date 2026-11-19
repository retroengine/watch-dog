// Runs once before the integration project (section 14.2): one PostgreSQL container for the whole run,
// migrated once. Each test file copies it as a template with createTestDatabase().
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { migrateToLatest } from './packages/db/src/migrate';

export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer('postgres:17').start();
  const templateUrl = container.getConnectionUri();
  await migrateToLatest(templateUrl);
  project.provide('templateDatabaseUrl', templateUrl);
  return async () => {
    await container.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabaseUrl: string;
  }
}
