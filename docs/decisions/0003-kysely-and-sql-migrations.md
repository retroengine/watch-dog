# 0003: Kysely with SQL migrations

- Date: 2026-11-19
- Status: accepted
- Milestone: M2

## Context

Watchdog's hardest queries are SQL-shaped: claiming due monitors with `FOR UPDATE SKIP LOCKED` (M5),
daily partitions created a week ahead, hourly rollups with `date_trunc(..., 'UTC')`, and summing latency
histograms (M8). I want types on ordinary queries without hiding that SQL, and migrations I can read.

## Options considered

1. **Prisma.** Pros: generated client, schema file, migration tooling. Cons: its own schema language,
   partitions and partial indexes need raw SQL anyway, and a query engine sits between me and Postgres.
2. **Drizzle.** Pros: TypeScript schema, close to SQL. Cons: the schema lives in TypeScript, so partitioned
   tables and special indexes still drop to raw SQL, and the migration diffing is one more thing to trust.
3. **Raw `pg` with hand-written types.** Pros: nothing hidden. Cons: types drift from the real schema and
   every row is `any` until checked.
4. **Kysely plus SQL migrations (chosen).** A typed query builder for ordinary queries, the `sql` tag for
   complex ones, migrations as plain SQL strings, and `kysely-codegen` generating types from the real database.

## Decision

Kysely with the `pg` driver. Each migration is a TypeScript file that runs plain SQL; a static index lists
them so esbuild can bundle the migrator. Types are generated from the migrated database
(`pnpm db:types`), never written by hand. Rows map to camelCase DTOs explicitly, with no camel-case plugin.

## Evidence

- `migrations.int.test.ts`: every migration applies to an empty database in order, a second run applies
  nothing, the free plan exists, sessions run in UTC and BIGINT arrives as a number.
- Integration tests copy a migrated template database per file (`createTestDatabase`), so each file gets
  a real, isolated PostgreSQL in milliseconds.
- Kysely runs PostgreSQL migrations inside a transaction with a lock, so two processes can't migrate at once.

## Consequences

- Easier: complex SQL stays readable; types always match the schema; no ORM behaviour to learn.
- Harder: no automatic migration diffing. I write every `ALTER` myself, and applied migrations are
  append-only (a hook blocks edits to migrations already on `main`).
- Watch: `CREATE INDEX CONCURRENTLY` can't run inside the migration transaction; use plain `CREATE INDEX`
  while tables are small. Kysely 0.29 moved `Migrator` to `kysely/migration`.
