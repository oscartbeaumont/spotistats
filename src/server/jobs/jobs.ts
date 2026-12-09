import { Context, Effect, Layer, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import { UpstreamError } from "~/api/errors";
import {
  MAX_ACTIVE_JOBS,
  TooManyActiveJobs,
  type JobEvent,
  type JobJson,
  type JobKind,
  JobSnapshot,
} from "~/api/jobs";
import { Jobs as JobsStore, type Job } from "../db/jobs";
import { JobHubs } from "./hub";
import { isTerminal } from "~/lib/jobs";
import { JobWorkflows } from "./workflows";

/**
 * The jobs service: the one place that creates, reads and cancels a job.
 *
 * The repository in `db/jobs.ts` owns the SQL; this service owns the rules
 * around it: at most two active jobs per account, the workflow instance is
 * started with the job id, and a cancel marks the row before telling the
 * workflow and every open tab.
 */

export interface CreateJobInput {
  readonly accountId: string;
  readonly kind: JobKind;
  /** Validated by the kind's own Effect Schema before this is called. */
  readonly params: JobJson;
  /**
   * A caller-derived id, for work whose request can be retried: the merge
   * derives it from the signed offer, so a double submit creates one job.
   * Every other caller gets a ULID.
   */
  readonly id?: string;
}

export interface JobDetail {
  readonly job: Job;
  /**
   * `JobHub`'s latest snapshot, or the throttled mirror in the row when the
   * hub cannot be reached. Null before the first event.
   */
  readonly snapshot: JobSnapshot | null;
}

export interface JobsOptions {
  /** Injected in tests so the throttle and timestamps are deterministic. */
  readonly now?: () => number;
  /**
   * The bucket holding a job's scratch files. A transfer snapshots its source
   * library here so a replay is deterministic; cancelling removes them, since
   * no replay can need them after the job is terminal.
   */
  readonly bucket?: R2Bucket;
}

/** Parses a `*_json` column, returning null for absent or corrupt data. */
export const decodeSnapshot = (text: string | null): JobSnapshot | null => {
  if (text === null) return null;

  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(JobSnapshot)(JSON.parse(text)),
    );
  } catch {
    // A row written by an older schema must not break the jobs list; the
    // snapshot is progress, not the source of truth.
    return null;
  }
};

const log = (message: string, cause: unknown) =>
  Effect.sync(() => {
    console.error(message, cause);
  });

/** Deletes the R2 scratch files a transfer wrote under its job id. */
const removeJobSnapshots = (
  bucket: R2Bucket,
  accountId: string,
  jobId: string,
): Effect.Effect<void, UpstreamError> =>
  Effect.tryPromise({
    try: async () => {
      const prefix = `transfers/${accountId}/${jobId}/`;
      let cursor: string | undefined;

      do {
        const listed = await bucket.list({ prefix, cursor });

        await Promise.all(
          listed.objects.map((object) => bucket.delete(object.key)),
        );

        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor !== undefined);
    },
    catch: () =>
      new UpstreamError({
        service: "storage",
        message: "Could not remove the cancelled job's transfer files",
        status: null,
      }),
  });

const limitReached = (): Effect.Effect<never, TooManyActiveJobs> =>
  Effect.fail(
    new TooManyActiveJobs({
      message: `You already have ${MAX_ACTIVE_JOBS} jobs running. Wait for one to finish.`,
      limit: MAX_ACTIVE_JOBS,
    }),
  );

const make = (options: JobsOptions = {}) =>
  Effect.gen(function* () {
    const store = yield* JobsStore;
    const hubs = yield* JobHubs;
    const workflows = yield* JobWorkflows;
    const now = options.now ?? Date.now;

    /** The hub's fresh snapshot, falling back to the row's throttled mirror. */
    const snapshotOf = (job: Job): Effect.Effect<JobSnapshot | null> =>
      Effect.tryPromise({
        try: () => hubs.forJob(job.id).snapshot(),
        catch: (cause) =>
          new UpstreamError({
            service: "job-hub",
            message: `Could not read the snapshot for ${job.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
            status: null,
          }),
      }).pipe(
        Effect.catchTags({
          UpstreamError: (error) =>
            log(`Could not read the JobHub snapshot for ${job.id}`, error).pipe(
              Effect.as(decodeSnapshot(job.progressJson)),
            ),
        }),
      );

    const get = (id: string) => store.byId(id);

    const detail = (id: string) =>
      Effect.gen(function* () {
        const job = yield* store.byId(id);

        if (job === null) return null;

        return { job, snapshot: yield* snapshotOf(job) };
      });

    /**
     * Null when the job does not exist or belongs to someone else.
     *
     * A `migrate` row belongs to the account the cutover moved, but it was
     * the administrator's work: the account's own routes must not see or
     * cancel a historical row.
     */
    const owned = (accountId: string, id: string) =>
      store.byId(id).pipe(
        Effect.map((job) =>
          job !== null && job.accountId === accountId && job.kind !== "migrate"
            ? job
            : null,
        ),
      );

    const detailFor = (accountId: string, id: string) =>
      owned(accountId, id).pipe(
        Effect.flatMap((job) =>
          job === null
            ? Effect.succeed(null)
            : snapshotOf(job).pipe(Effect.map((snapshot) => ({ job, snapshot }))),
        ),
      );

    const list = (accountId: string, limit: number) =>
      store.listByAccount(accountId, limit);

    const markSeen = (id: string) => store.markResultSeen(id, now());

    const create = (input: CreateJobInput) =>
      Effect.gen(function* () {
        // The cap is enforced inside this INSERT, so two concurrent creates
        // cannot both win the last slot.
        const fields = {
          accountId: input.accountId,
          kind: input.kind,
          paramsJson: JSON.stringify(input.params),
        };
        const job = yield* store.create(
          input.id === undefined ? fields : { ...fields, id: input.id },
          now(),
        );

        if (job === null) {
          // A caller-supplied id makes creation idempotent: the racing request
          // finds the row the first one inserted and shares its job.
          if (input.id !== undefined) {
            const existing = yield* store.byId(input.id);

            if (existing !== null) return existing;
          }

          return yield* limitReached();
        }

        // Record the instance before starting it: the id is the job id, so a
        // cancel that arrives mid-start can still find and stop it.
        yield* store.setWorkflowInstanceId(job.id, job.id, now());

        const failure = yield* workflows
          .start(input.kind, job.id, input.params)
          .pipe(
            Effect.match({
              onFailure: (error) => error,
              onSuccess: () => null,
            }),
          );

        if (failure !== null) {
          const at = now();

          yield* store.finish(
            job.id,
            {
              status: "failed",
              resultJson: null,
              error: failure.message,
            },
            at,
          );
        }

        return (yield* store.byId(job.id)) ?? job;
      });

    const cancel = (job: Job) =>
      Effect.gen(function* () {
        if (isTerminal(job.status)) return job;

        const at = now();

        // Write the row first: cancellation must survive an unreachable hub.
        yield* store.finish(
          job.id,
          { status: "cancelled", resultJson: null, error: null },
          at,
        );

        const event: JobEvent = {
          type: "failed",
          error: "cancelled",
          reason: "cancelled",
        };

        yield* Effect.tryPromise({
          try: () => hubs.forJob(job.id).publish(event),
          catch: (cause) =>
            new UpstreamError({
              service: "job-hub",
              message: `Could not broadcast the cancel for ${job.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
              status: null,
            }),
        }).pipe(
          Effect.catchTags({
            UpstreamError: (error) =>
              log(`Could not broadcast the cancel for ${job.id}`, error),
          }),
        );

        if (job.workflowInstanceId !== null) {
          yield* workflows
            .terminate(job.kind, job.workflowInstanceId)
            .pipe(
              Effect.catchTags({
                JobWorkflowFailed: (error) =>
                  log(`Could not stop the workflow for ${job.id}`, error),
              }),
            );
        }

        // The workflow may never get to run its own cleanup after terminate,
        // so the cancel removes the transfer snapshots here. A failed cleanup
        // costs storage, not the job's outcome.
        if (options.bucket !== undefined) {
          yield* removeJobSnapshots(
            options.bucket,
            job.accountId,
            job.id,
          ).pipe(
            Effect.catchTags({
              UpstreamError: (error) =>
                log(`Could not remove the transfer files for ${job.id}`, error),
            }),
          );
        }

        return (yield* store.byId(job.id)) ?? job;
      });

    return {
      create,
      get,
      detail,
      detailFor,
      owned,
      list,
      markSeen,
      cancel,
    };
  });

export interface JobsService {
  readonly create: (
    input: CreateJobInput,
  ) => Effect.Effect<Job, TooManyActiveJobs | UpstreamError>;
  readonly get: (id: string) => Effect.Effect<Job | null, UpstreamError>;
  readonly detail: (
    id: string,
  ) => Effect.Effect<JobDetail | null, UpstreamError>;
  readonly detailFor: (
    accountId: string,
    id: string,
  ) => Effect.Effect<JobDetail | null, UpstreamError>;
  readonly owned: (
    accountId: string,
    id: string,
  ) => Effect.Effect<Job | null, UpstreamError>;
  readonly list: (
    accountId: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Job>, UpstreamError>;
  readonly markSeen: (id: string) => Effect.Effect<boolean, UpstreamError>;
  readonly cancel: (job: Job) => Effect.Effect<Job, UpstreamError>;
}

/**
 * Named `Jobs` to match the task's API even though the repository in
 * `db/jobs.ts` is also called `Jobs`; the repository is imported as
 * `JobsStore` everywhere it meets this service.
 */
export class Jobs extends Context.Service<Jobs, JobsService>()(
  "spotistats/jobs/Jobs",
) {
  static readonly make = make;
}

export const JobsLive = (
  options?: JobsOptions,
): Layer.Layer<Jobs, never, SqlClient | JobHubs | JobWorkflows> =>
  Layer.effect(Jobs, make(options)).pipe(Layer.provide(JobsStore.layer));
