import { Option, Schema } from "effect";

/**
 * What one legacy user's migration reports back (T37).
 *
 * It is the per-user workflow's output, the `jobs` result and one entry in the
 * run's admin report, so one schema keeps all three in step. The counters are
 * null on a failure that happened before the plan was read.
 */
export const MigrateUserReport = Schema.Struct({
  spotifyUserId: Schema.String,
  status: Schema.Literals(["succeeded", "failed"]),
  accountId: Schema.NullOr(Schema.String),
  legacyListens: Schema.NullOr(Schema.Finite),
  migratedPlays: Schema.NullOr(Schema.Finite),
  duplicates: Schema.NullOr(Schema.Finite),
  skipped: Schema.NullOr(Schema.Finite),
  legacyListeningMs: Schema.NullOr(Schema.Finite),
  migratedListeningMs: Schema.NullOr(Schema.Finite),
  countsMatch: Schema.Boolean,
  listeningMsMatch: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  durationMs: Schema.Finite,
});

export type MigrateUserReport = typeof MigrateUserReport.Type;

export const MigrationRunReport = Schema.Struct({
  users: Schema.Array(MigrateUserReport),
});

export type MigrationRunReport = typeof MigrationRunReport.Type;

/** A report from a workflow this build started; anything else is ignored. */
export const decodeMigrateUserReport = (
  value: unknown,
): MigrateUserReport | null =>
  Option.getOrNull(Schema.decodeUnknownOption(MigrateUserReport)(value));

export const encodeRunReport = (users: ReadonlyArray<MigrateUserReport>): string =>
  JSON.stringify({ users } satisfies MigrationRunReport);

/** The report for a user whose workflow threw before writing its own. */
export const failedUserReport = (
  spotifyUserId: string,
  error: string,
  durationMs: number,
): MigrateUserReport => ({
  spotifyUserId,
  status: "failed",
  accountId: null,
  legacyListens: null,
  migratedPlays: null,
  duplicates: null,
  skipped: null,
  legacyListeningMs: null,
  migratedListeningMs: null,
  countsMatch: false,
  listeningMsMatch: false,
  error,
  durationMs,
});
