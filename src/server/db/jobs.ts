import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";
import { MAX_ACTIVE_JOBS } from "~/api/jobs";
import { ulid } from "~/lib/ulid";

import { databaseError } from "./error";

/**
 * Jobs: the durable record of long-running work (ARCHITECTURE §8).
 *
 * D1 is the source of truth for status and results, so a closed tab loses
 * nothing; `JobHub` (T09) only fans out live progress. `params_json`,
 * `progress_json` and `result_json` are validated by Effect Schema per kind
 * before they are written here.
 */
/**
 * `migrate` is retained because the contract still decodes rows the cutover
 * wrote; nothing creates one now, and the queries below hide them from the
 * account.
 */
export type JobKind =
  | "import"
  | "transfer"
  | "backup"
  | "restore"
  | "merge"
  | "migrate";

export type JobStatus =
  | "queued"
  | "running"
  | "needs_review"
  | "writing"
  | "waiting_quota"
  | "succeeded"
  | "failed"
  | "cancelled";

/** A job that still counts against the two-active-jobs limit (PLAN.md). */
export type ActiveJobStatus =
  | "queued"
  | "running"
  | "needs_review"
  | "writing"
  | "waiting_quota";

export type FinishedJobStatus = "succeeded" | "failed" | "cancelled";

export interface Job {
  readonly id: string;
  readonly accountId: string;
  readonly kind: JobKind;
  readonly status: JobStatus;
  readonly paramsJson: string;
  /** The last snapshot published through JobHub. */
  readonly progressJson: string | null;
  readonly resultJson: string | null;
  readonly error: string | null;
  /** The Workflows instance, used to cancel it. */
  readonly workflowInstanceId: string | null;
  /** False until the owner has seen the finished job; drives the badge. */
  readonly resultSeen: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
}

export interface NewJob {
  readonly accountId: string;
  readonly kind: JobKind;
  readonly paramsJson: string;
  /**
   * Supplied by work whose request can be retried: the merge derives it from
   * the signed offer, so a double submit creates one job. Every other caller
   * gets a ULID.
   */
  readonly id?: string;
}

export interface JobResult {
  readonly status: FinishedJobStatus;
  readonly resultJson: string | null;
  readonly error: string | null;
}

interface JobRow {
  id: string;
  accountId: string;
  kind: string;
  status: string;
  paramsJson: string;
  progressJson: string | null;
  resultJson: string | null;
  error: string | null;
  workflowInstanceId: string | null;
  resultSeen: number;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

const jobColumns = `
  id,
  account_id AS accountId,
  kind,
  status,
  params_json AS paramsJson,
  progress_json AS progressJson,
  result_json AS resultJson,
  error,
  workflow_instance_id AS workflowInstanceId,
  result_seen AS resultSeen,
  created_at AS createdAt,
  updated_at AS updatedAt,
  finished_at AS finishedAt
`;

const toJob = (row: JobRow): Job => ({
  id: row.id,
  accountId: row.accountId,
  kind: row.kind as JobKind,
  status: row.status as JobStatus,
  paramsJson: row.paramsJson,
  progressJson: row.progressJson,
  resultJson: row.resultJson,
  error: row.error,
  workflowInstanceId: row.workflowInstanceId,
  resultSeen: row.resultSeen === 1,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  finishedAt: row.finishedAt,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  /**
   * Inserts a queued job, unless the account already has the maximum active.
   *
   * The cap is part of the INSERT's WHERE clause rather than a count followed
   * by an insert: two concurrent creates would otherwise both pass the count
   * and leave the account over the limit. Zero rows means the cap was reached
   * (or, for a caller-supplied id, that a racing create already inserted it).
   */
  const create = (input: NewJob, now: number) =>
    sql<JobRow>`
      INSERT INTO jobs
        (id, account_id, kind, status, params_json, progress_json, result_json, error,
         workflow_instance_id, result_seen, created_at, updated_at, finished_at)
      SELECT
        ${input.id ?? ulid()}, ${input.accountId}, ${input.kind}, 'queued', ${input.paramsJson},
        NULL, NULL, NULL, NULL, 0, ${now}, ${now}, NULL
      -- Historical migrate rows are not the account's work, so they never
      -- hold a slot against its cap.
      WHERE (
        SELECT COUNT(*)
        FROM jobs
        WHERE account_id = ${input.accountId}
          AND kind <> 'migrate'
          AND status IN ('queued', 'running', 'needs_review', 'writing', 'waiting_quota')
      ) < ${MAX_ACTIVE_JOBS}
      ON CONFLICT (id) DO NOTHING
      RETURNING ${sql.literal(jobColumns)}
    `.pipe(
      Effect.mapError(databaseError("Failed to create the job")),
      Effect.map((rows): Job | null => {
        const row = rows[0];

        return row ? toJob(row) : null;
      }),
    );

  const byId = (id: string) =>
    sql<JobRow>`
      SELECT ${sql.literal(jobColumns)}
      FROM jobs
      WHERE id = ${id}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the job")),
      Effect.map((rows): Job | null => {
        const row = rows[0];

        return row ? toJob(row) : null;
      }),
    );

  /** Newest first; the Library and Job pages read this. */
  const listByAccount = (accountId: string, limit: number) =>
    sql<JobRow>`
      SELECT ${sql.literal(jobColumns)}
      FROM jobs
      WHERE account_id = ${accountId}
        -- A historical migration row is not the account's work; the Library
        -- must never show one.
        AND kind <> 'migrate'
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `.pipe(
      Effect.mapError(databaseError("Failed to list the account's jobs")),
      Effect.map((rows) => rows.map(toJob)),
    );

  /**
   * The transfer cap (two active jobs) is enforced by the caller from this
   * count; a `needs_review` job keeps its slot for the whole review window.
   */
  const activeCount = (accountId: string) =>
    sql<{ count: number }>`
      SELECT COUNT(*) AS count
      FROM jobs
      WHERE account_id = ${accountId}
        -- A historical migration row is the administrator's, not the
        -- account's, so it never holds one of the two active slots.
        AND kind <> 'migrate'
        AND status IN ('queued', 'running', 'needs_review', 'writing', 'waiting_quota')
    `.pipe(
      Effect.mapError(databaseError("Failed to count the account's active jobs")),
      Effect.map((rows) => rows[0]?.count ?? 0),
    );

  /** Finished jobs whose result the owner has not opened yet (Library badge). */
  const unseenCount = (accountId: string) =>
    sql<{ count: number }>`
      SELECT COUNT(*) AS count
      FROM jobs
      WHERE account_id = ${accountId}
        -- Historical migration jobs finished many per account; they are not
        -- the account's work and must not raise the Library badge.
        AND kind <> 'migrate'
        AND result_seen = 0
        AND status IN ('succeeded', 'failed', 'cancelled')
    `.pipe(
      Effect.mapError(databaseError("Failed to count the unseen jobs")),
      Effect.map((rows) => rows[0]?.count ?? 0),
    );

  /**
   * Moves a running job's status. A finished row is never reopened: a workflow
   * that outlived a cancel must not turn it back into `running`. False means
   * the row was already finished and the caller should read D1's outcome.
   */
  const setStatus = (id: string, status: JobStatus, now: number) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET status = ${status}, updated_at = ${now}
      WHERE id = ${id}
        AND finished_at IS NULL
        AND status NOT IN ('succeeded', 'failed', 'cancelled')
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the job's status")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Called at most once a second by JobHub, not on every event. A finished row
   * keeps the progress it had when it finished, so a late snapshot cannot
   * overwrite a terminal state with stale `running` progress.
   */
  const setProgress = (id: string, progressJson: string, now: number) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET progress_json = ${progressJson}, updated_at = ${now}
      WHERE id = ${id}
        AND finished_at IS NULL
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to store the job's progress")),
      Effect.map((rows) => rows.length > 0),
    );

  const setWorkflowInstanceId = (
    id: string,
    workflowInstanceId: string,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET workflow_instance_id = ${workflowInstanceId}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to store the workflow instance")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Writes a terminal state, unless the row is already finished differently.
   *
   * A cancel can land while a workflow's last `done` is still in flight; the
   * first terminal outcome wins, and a replay of the same outcome is allowed
   * so a retried D1 write is still idempotent.
   */
  const finish = (id: string, result: JobResult, now: number) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET
        status = ${result.status},
        result_json = ${result.resultJson},
        error = ${result.error},
        updated_at = ${now},
        finished_at = ${now}
      WHERE id = ${id}
        AND (finished_at IS NULL OR status = ${result.status})
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to finish the job")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Hands one account's jobs to another when the accounts merge (T22).
   *
   * The rows keep their ids, so a job's workflow instance and every open tab
   * still address the same job; only its owner moves.
   */
  const moveToAccount = (
    fromAccountId: string,
    toAccountId: string,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET account_id = ${toAccountId}, updated_at = ${now}
      WHERE account_id = ${fromAccountId}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to move the account's jobs")),
      Effect.map((rows) => rows.length),
    );

  const markResultSeen = (id: string, now: number) =>
    sql<{ id: string }>`
      UPDATE jobs
      SET result_seen = 1, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to mark the job's result as seen")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * The ids the nightly cleanup will delete, read before the rows go so their
   * JobHubs can be cleared too. Unfinished jobs are never listed.
   */
  const finishedBefore = (beforeMs: number) =>
    sql<{ id: string }>`
      SELECT id
      FROM jobs
      WHERE finished_at IS NOT NULL AND finished_at < ${beforeMs}
      ORDER BY finished_at ASC, id ASC
    `.pipe(
      Effect.mapError(databaseError("Failed to list the finished jobs")),
      Effect.map((rows) => rows.map((row) => row.id)),
    );

  /**
   * The nightly cleanup; unfinished jobs are never removed. The deleted ids
   * are returned so exactly their JobHubs are cleared, rather than every hub
   * finished before the cutoff (which could include one inserted since).
   */
  const removeFinishedBefore = (beforeMs: number) =>
    sql<{ id: string }>`
      DELETE FROM jobs
      WHERE finished_at IS NOT NULL AND finished_at < ${beforeMs}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the finished jobs")),
      Effect.map((rows) => rows.map((row) => row.id)),
    );

  return {
    create,
    byId,
    listByAccount,
    activeCount,
    unseenCount,
    setStatus,
    setProgress,
    setWorkflowInstanceId,
    finish,
    moveToAccount,
    markResultSeen,
    finishedBefore,
    removeFinishedBefore,
  };
});

export interface JobsService {
  /** Null when the account already has the maximum active jobs. */
  readonly create: (
    input: NewJob,
    now: number,
  ) => Effect.Effect<Job | null, UpstreamError>;
  readonly byId: (id: string) => Effect.Effect<Job | null, UpstreamError>;
  readonly listByAccount: (
    accountId: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Job>, UpstreamError>;
  readonly activeCount: (accountId: string) => Effect.Effect<number, UpstreamError>;
  readonly unseenCount: (accountId: string) => Effect.Effect<number, UpstreamError>;
  readonly setStatus: (
    id: string,
    status: JobStatus,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setProgress: (
    id: string,
    progressJson: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setWorkflowInstanceId: (
    id: string,
    workflowInstanceId: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly finish: (
    id: string,
    result: JobResult,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  /** Moves every job of one account to another (T22); returns how many. */
  readonly moveToAccount: (
    fromAccountId: string,
    toAccountId: string,
    now: number,
  ) => Effect.Effect<number, UpstreamError>;
  readonly markResultSeen: (
    id: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly finishedBefore: (
    beforeMs: number,
  ) => Effect.Effect<ReadonlyArray<string>, UpstreamError>;
  readonly removeFinishedBefore: (
    beforeMs: number,
  ) => Effect.Effect<ReadonlyArray<string>, UpstreamError>;
}

export class Jobs extends Context.Service<Jobs, JobsService>()(
  "spotistats/db/Jobs",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
