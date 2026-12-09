import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";

import { databaseError, firstRow } from "../db/error";

/**
 * The cutover coordinator's durable record (T37).
 *
 * A `jobs` row cannot carry the run: the table needs an owning account and the
 * coordinator starts before any account exists. This row holds what the admin
 * endpoint reports while the run is in flight and what the runbook quotes
 * afterwards. The per-user work still logs to `jobs` with kind `migrate`.
 */
export type LegacyMigrationStatus = "running" | "succeeded" | "failed";

export interface LegacyMigrationRun {
  readonly id: string;
  readonly status: LegacyMigrationStatus;
  readonly usersTotal: number;
  readonly usersDone: number;
  readonly usersFailed: number;
  /** The per-user report, as JSON; written as users finish. */
  readonly reportJson: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
}

interface RunRow {
  id: string;
  status: string;
  usersTotal: number;
  usersDone: number;
  usersFailed: number;
  reportJson: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

const runColumns = `
  id,
  status,
  users_total AS usersTotal,
  users_done AS usersDone,
  users_failed AS usersFailed,
  report_json AS reportJson,
  error,
  created_at AS createdAt,
  updated_at AS updatedAt,
  finished_at AS finishedAt
`;

const toRun = (row: RunRow): LegacyMigrationRun => ({
  id: row.id,
  status: row.status as LegacyMigrationStatus,
  usersTotal: row.usersTotal,
  usersDone: row.usersDone,
  usersFailed: row.usersFailed,
  reportJson: row.reportJson,
  error: row.error,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  finishedAt: row.finishedAt,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const create = (id: string, now: number) =>
    sql<RunRow>`
      INSERT INTO legacy_migrations
        (id, status, users_total, users_done, users_failed, report_json, error,
         created_at, updated_at, finished_at)
      VALUES (${id}, 'running', 0, 0, 0, NULL, NULL, ${now}, ${now}, NULL)
      RETURNING ${sql.literal(runColumns)}
    `.pipe(
      Effect.mapError(databaseError("Failed to create the legacy migration")),
      Effect.flatMap(firstRow<RunRow>("Failed to create the legacy migration")),
      Effect.map(toRun),
    );

  const byId = (id: string) =>
    sql<RunRow>`
      SELECT ${sql.literal(runColumns)}
      FROM legacy_migrations
      WHERE id = ${id}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the legacy migration")),
      Effect.map((rows): LegacyMigrationRun | null => {
        const row = rows[0];

        return row ? toRun(row) : null;
      }),
    );

  /** Records the size of the run once the coordinator knows the user list. */
  const setTotal = (id: string, usersTotal: number, now: number) =>
    sql<{ id: string }>`
      UPDATE legacy_migrations
      SET users_total = ${usersTotal}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the legacy migration")),
      Effect.map((rows) => rows.length > 0),
    );

  /** Writes the counters and the report after a scheduler cycle. */
  const setProgress = (
    id: string,
    progress: {
      readonly usersTotal: number;
      readonly usersDone: number;
      readonly usersFailed: number;
      readonly reportJson: string;
    },
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE legacy_migrations
      SET
        users_total = ${progress.usersTotal},
        users_done = ${progress.usersDone},
        users_failed = ${progress.usersFailed},
        report_json = ${progress.reportJson},
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the legacy migration")),
      Effect.map((rows) => rows.length > 0),
    );

  const finish = (
    id: string,
    result: {
      readonly status: "succeeded" | "failed";
      readonly reportJson: string;
      readonly error: string | null;
    },
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE legacy_migrations
      SET
        status = ${result.status},
        report_json = ${result.reportJson},
        error = ${result.error},
        updated_at = ${now},
        finished_at = ${now}
      WHERE id = ${id} AND status = 'running'
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to finish the legacy migration")),
      Effect.map((rows) => rows.length > 0),
    );

  return { create, byId, setTotal, setProgress, finish };
});

export interface LegacyMigrationsService {
  readonly create: (
    id: string,
    now: number,
  ) => Effect.Effect<LegacyMigrationRun, UpstreamError>;
  readonly byId: (
    id: string,
  ) => Effect.Effect<LegacyMigrationRun | null, UpstreamError>;
  readonly setTotal: (
    id: string,
    usersTotal: number,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setProgress: (
    id: string,
    progress: {
      readonly usersTotal: number;
      readonly usersDone: number;
      readonly usersFailed: number;
      readonly reportJson: string;
    },
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly finish: (
    id: string,
    result: {
      readonly status: "succeeded" | "failed";
      readonly reportJson: string;
      readonly error: string | null;
    },
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
}

export class LegacyMigrations extends Context.Service<
  LegacyMigrations,
  LegacyMigrationsService
>()("spotistats/migration/LegacyMigrations") {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
