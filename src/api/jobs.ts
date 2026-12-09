import { Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { UpstreamError } from "./errors";

/**
 * Long-running work and its live progress (ARCHITECTURE §8).
 *
 * D1 is the source of truth for a job's status and result; `JobHub` holds the
 * latest progress snapshot and fans out the events below over WebSockets. Both
 * sides import these schemas, so the worker and the browser cannot disagree
 * about the shape of an event.
 *
 * The WebSocket upgrade itself is not an `HttpApi` endpoint: Workers hands the
 * connection to the Durable Object through `fetch`, so the worker's middleware
 * validates the session and forwards the upgrade (see `jobs/live.ts`).
 */

/** A JSON value as stored in the repositories' `*_json` columns. */
export type JobJson = Schema.Json;

/**
 * `migrate` is kept in the contract because D1 can still hold rows the
 * cutover's admin workflow wrote. Nothing creates one now; the value stays so
 * an old row still decodes instead of breaking the jobs list.
 */
export const JobKind = Schema.Literals([
  "import",
  "transfer",
  "backup",
  "restore",
  "merge",
  "migrate",
]);

export type JobKind = typeof JobKind.Type;

export const JobStatus = Schema.Literals([
  "queued",
  "running",
  "needs_review",
  "writing",
  "waiting_quota",
  "succeeded",
  "failed",
  "cancelled",
]);

export type JobStatus = typeof JobStatus.Type;

/** How one transfer row stands; `review` and `missing` are what the UI pages. */
export const JobItemStatus = Schema.Literals([
  "pending",
  "matched",
  "review",
  "missing",
  "written",
  "skipped",
  "failed",
]);

export type JobItemStatus = typeof JobItemStatus.Type;

/**
 * One row of a transfer's per-item list, before the JobHub assigns its row id.
 *
 * `source` is the item read from the source library, `chosen` the match the
 * engine picked (when there is one) and `candidates` the alternatives a person
 * can choose in review. They are JSON because their shape belongs to the
 * service abstraction (T10) rather than to the job contract.
 */
export const JobItemInput = Schema.Struct({
  /** Stable identity within the job, so a retried batch does not duplicate. */
  itemKey: Schema.String,
  status: JobItemStatus,
  source: Schema.Json,
  chosen: Schema.NullOr(Schema.Json),
  candidates: Schema.Array(Schema.Json),
});

export type JobItemInput = typeof JobItemInput.Type;

/**
 * A stored row: the input plus the id the JobHub's SQLite assigned.
 *
 * The id is the paging cursor for `GET /api/jobs/:id/items` and the key the
 * live list uses, which is why the hub broadcasts the stored row rather than
 * the input a workflow published.
 */
export const JobItem = Schema.Struct({
  id: Schema.Finite,
  ...JobItemInput.fields,
});

export type JobItem = typeof JobItem.Type;

export const JobProgress = Schema.Struct({
  done: Schema.Finite,
  total: Schema.Finite,
  label: Schema.optional(Schema.String),
});

export type JobProgress = typeof JobProgress.Type;

export const ReviewCounts = Schema.Struct({
  review: Schema.Finite,
  missing: Schema.Finite,
});

export type ReviewCounts = typeof ReviewCounts.Type;

/**
 * The latest state of a job as `JobHub` knows it.
 *
 * It is persisted in the object's storage, mirrored to `jobs.progress_json`
 * and sent to every tab on connect, so a reconnect or a closed tab picks up
 * exactly where the workflow is. Every field is optional progress: the job's
 * authoritative status and result remain the D1 row.
 */
export const JobSnapshot = Schema.Struct({
  status: JobStatus,
  phase: Schema.NullOr(Schema.String),
  progress: Schema.NullOr(JobProgress),
  needsReview: Schema.NullOr(ReviewCounts),
  quotaWait: Schema.NullOr(
    Schema.Struct({ resumesAtMs: Schema.Finite }),
  ),
  done: Schema.NullOr(Schema.Struct({ result: Schema.Json })),
  failed: Schema.NullOr(
    Schema.Struct({
      error: Schema.String,
      reason: Schema.NullOr(Schema.Literal("cancelled")),
    }),
  ),
  updatedAt: Schema.Finite,
});

export type JobSnapshot = typeof JobSnapshot.Type;

/** The events a workflow publishes, exactly as ARCHITECTURE §8 lists them. */
export const JobEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("phase"), phase: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("progress"),
    done: Schema.Finite,
    total: Schema.Finite,
    label: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("item"), item: JobItemInput }),
  Schema.Struct({
    type: Schema.Literal("needs_review"),
    counts: ReviewCounts,
  }),
  Schema.Struct({ type: Schema.Literal("quota_wait"), resumesAtMs: Schema.Finite }),
  Schema.Struct({ type: Schema.Literal("done"), result: Schema.Json }),
  Schema.Struct({
    type: Schema.Literal("failed"),
    error: Schema.String,
    reason: Schema.optional(Schema.Literal("cancelled")),
  }),
]);

export type JobEvent = typeof JobEvent.Type;

/**
 * The same §8 events, as a tab receives them.
 *
 * Only `item` differs: the hub has written the row, so it carries the stored
 * id the review list pages and keys by.
 */
export const JobLiveEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("phase"), phase: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("progress"),
    done: Schema.Finite,
    total: Schema.Finite,
    label: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("item"), item: JobItem }),
  Schema.Struct({
    type: Schema.Literal("needs_review"),
    counts: ReviewCounts,
  }),
  Schema.Struct({ type: Schema.Literal("quota_wait"), resumesAtMs: Schema.Finite }),
  Schema.Struct({ type: Schema.Literal("done"), result: Schema.Json }),
  Schema.Struct({
    type: Schema.Literal("failed"),
    error: Schema.String,
    reason: Schema.optional(Schema.Literal("cancelled")),
  }),
]);

export type JobLiveEvent = typeof JobLiveEvent.Type;

/**
 * What a tab receives on the live socket.
 *
 * The first message is always a snapshot, so a reconnect does not have to
 * replay every event it missed; the rest are the §8 events as they happen.
 */
export const JobSocketMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), snapshot: JobSnapshot }),
  JobLiveEvent,
]);

export type JobSocketMessage = typeof JobSocketMessage.Type;

export const JobRecord = Schema.Struct({
  id: Schema.String,
  kind: JobKind,
  status: JobStatus,
  params: Schema.Json,
  /** Mirrors the job's row, or the live snapshot when the hub is reachable. */
  progress: Schema.NullOr(JobSnapshot),
  result: Schema.NullOr(Schema.Json),
  error: Schema.NullOr(Schema.String),
  resultSeen: Schema.Boolean,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  finishedAt: Schema.NullOr(Schema.Finite),
});

export type JobRecord = typeof JobRecord.Type;

export const JobList = Schema.Struct({
  jobs: Schema.Array(JobRecord),
});

export type JobList = typeof JobList.Type;

export const JobItemsPage = Schema.Struct({
  items: Schema.Array(JobItem),
  /** Pass as `cursor` for the next page; null when this was the last one. */
  nextCursor: Schema.NullOr(Schema.Finite),
  /** Rows matching the filter, not just this page. */
  total: Schema.Finite,
});

export type JobItemsPage = typeof JobItemsPage.Type;

/**
 * The transfer cap (two active jobs per account, PLAN.md). Declared so the
 * API that starts a job can answer 409 instead of an unexplained 500.
 */
export class TooManyActiveJobs extends Schema.TaggedError<
  TooManyActiveJobs,
  { readonly brand: unique symbol }
>()("TooManyActiveJobs", {
  message: Schema.String,
  limit: Schema.Finite,
}) {}

export const MAX_ACTIVE_JOBS = 2;

/**
 * The declared 409 for endpoints that start a job (T18/T20). Wrapped here so
 * every caller maps the service's error to the same status and shape.
 */
export const TooManyActiveJobsConflict =
  HttpApiSchema.status(409)(TooManyActiveJobs);

const jobErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

const JobId = Schema.String.check(Schema.isMinLength(1));

export const JobGroup = HttpApiGroup.make("jobs").add(
  HttpApiEndpoint.get("list", "/api/jobs", {
    query: {
      limit: Schema.optional(Schema.FiniteFromString),
    },
    success: JobList,
    error: jobErrors,
  }),
  HttpApiEndpoint.get("get", "/api/jobs/:id", {
    params: { id: JobId },
    success: JobRecord,
    error: jobErrors,
  }),
  HttpApiEndpoint.get("items", "/api/jobs/:id/items", {
    params: { id: JobId },
    query: {
      status: Schema.optional(JobItemStatus),
      cursor: Schema.optional(Schema.FiniteFromString),
      limit: Schema.optional(Schema.FiniteFromString),
      /**
       * Oldest first is the review order; `desc` is the job page's streaming
       * list, so a reload shows the newest matches without paging through all
       * of them.
       */
      order: Schema.optional(Schema.Literals(["asc", "desc"])),
    },
    success: JobItemsPage,
    error: jobErrors,
  }),
  HttpApiEndpoint.post("cancel", "/api/jobs/:id/cancel", {
    params: { id: JobId },
    success: JobRecord,
    error: jobErrors,
  }),
  /**
   * Marks a finished job's result as seen, which clears the Library badge and
   * stops the "your transfer finished" toast from returning.
   */
  HttpApiEndpoint.post("seen", "/api/jobs/:id/seen", {
    params: { id: JobId },
    success: JobRecord,
    error: jobErrors,
  }),
);
