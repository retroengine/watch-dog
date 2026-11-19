import { sql, type Kysely } from 'kysely';

// Section 10.4: Better Auth's tables, printed by `pnpm --filter @watchdog/api auth:schema` against
// better-auth 1.7 and reviewed. Its names are camelCase and quoted; IDs are TEXT. "user" is always quoted.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE "user" (
      "id"            TEXT NOT NULL PRIMARY KEY,
      "name"          TEXT NOT NULL,
      "email"         TEXT NOT NULL UNIQUE,
      "emailVerified" BOOLEAN NOT NULL,
      "image"         TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `.execute(db);

  await sql`
    CREATE TABLE "session" (
      "id"        TEXT NOT NULL PRIMARY KEY,
      "expiresAt" TIMESTAMPTZ NOT NULL,
      "token"     TEXT NOT NULL UNIQUE,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMPTZ NOT NULL,
      "ipAddress" TEXT,
      "userAgent" TEXT,
      "userId"    TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
    )
  `.execute(db);

  // Also holds the password hash for email sign-ins.
  await sql`
    CREATE TABLE "account" (
      "id"                    TEXT NOT NULL PRIMARY KEY,
      "accountId"             TEXT NOT NULL,
      "providerId"            TEXT NOT NULL,
      "userId"                TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
      "accessToken"           TEXT,
      "refreshToken"          TEXT,
      "idToken"               TEXT,
      "accessTokenExpiresAt"  TIMESTAMPTZ,
      "refreshTokenExpiresAt" TIMESTAMPTZ,
      "scope"                 TEXT,
      "password"              TEXT,
      "createdAt"             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"             TIMESTAMPTZ NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE TABLE "verification" (
      "id"         TEXT NOT NULL PRIMARY KEY,
      "identifier" TEXT NOT NULL,
      "value"      TEXT NOT NULL,
      "expiresAt"  TIMESTAMPTZ NOT NULL,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `.execute(db);

  await sql`
    CREATE TABLE "rateLimit" (
      "id"          TEXT NOT NULL PRIMARY KEY,
      "key"         TEXT NOT NULL UNIQUE,
      "count"       INTEGER NOT NULL,
      "lastRequest" BIGINT NOT NULL
    )
  `.execute(db);

  await sql`CREATE INDEX "session_userId_idx" ON "session" ("userId")`.execute(db);
  await sql`CREATE INDEX "account_userId_idx" ON "account" ("userId")`.execute(db);
  await sql`CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier")`.execute(db);
}
