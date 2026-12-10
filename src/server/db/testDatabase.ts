import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { D1Client } from "@effect/sql-d1";
import { Effect } from "effect";
import type { Context, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { SqliteD1 } from "../sqliteD1";

/**
 * An in-memory D1 database with the global schema applied.
 *
 * The repositories are only tested through the driver the Worker uses, so the
 * SQL is exactly what D1 would receive. Migrations are applied in order so the
 * suite also proves each migration stacks on the ones before it.
 */
export interface TestDatabase {
  readonly database: DatabaseSync;
  /** Runs a program against the database and resolves with its result. */
  readonly run: <A, E>(
    program: (sql: SqlClient) => Effect.Effect<A, E>,
  ) => Promise<A>;
  readonly close: () => void;
}

const migrations = [
  "0001_spotify_tracking.sql",
  "0002_colossal_selene.sql",
  "0003_accounts.sql",
  "0004_usernames_active_unique.sql",
  "0005_legacy_migrations.sql",
  "0006_drop_legacy.sql",
  "0007_marketing_emails.sql",
  "0008_contact_email.sql",
  "0009_default_contact_email.sql",
  "0010_spotify_email_verified.sql",
  "0011_profile_periods.sql",
  "0012_profile_avatar_service.sql",
  "0013_drop_profile_show_avatar.sql",
] as const;

export const createTestDatabase = (): TestDatabase => {
  const database = new DatabaseSync(":memory:");

  for (const migration of migrations) {
    database.exec(
      readFileSync(
        new URL(`../../../migrations/${migration}`, import.meta.url),
        "utf8",
      ),
    );
  }

  const run = <A, E>(
    program: (sql: SqlClient) => Effect.Effect<A, E>,
  ): Promise<A> =>
    Effect.runPromise(
      Effect.gen(function* () {
        return yield* program(yield* SqlClient);
      }).pipe(
        Effect.provide(D1Client.layer({ db: new SqliteD1(database) })),
      ),
    );

  return { database, run, close: () => database.close() };
};

/**
 * Runs a program with one repository provided on top of the test database.
 *
 * The service is built inside the `run` callback, where the SqlClient already
 * exists as a value, so a test only names the layer it wants.
 */
export const withService =
  <Self, Shape>(
    service: Context.Service<Self, Shape>,
    layer: Layer.Layer<Self, never, SqlClient>,
  ) =>
  <A, E>(
    test: TestDatabase,
    program: (service: Shape) => Effect.Effect<A, E>,
  ): Promise<A> =>
    test.run((sql) =>
      Effect.gen(function* () {
        return yield* program(yield* service);
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(SqlClient, sql),
      ),
    );
