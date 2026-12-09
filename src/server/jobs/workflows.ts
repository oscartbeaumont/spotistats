import { Context, Effect, Layer, Schema } from "effect";

import type { JobKind, JobJson } from "~/api/jobs";

/**
 * Starting and stopping the Workflow instance behind a job.
 *
 * The jobs service owns the D1 row; this service owns the platform call, so a
 * test can assert which workflow was started and which instance was
 * terminated without a Workflow binding.
 */

/** The subset of a Workflow instance this module needs. */
export interface JobWorkflowInstance {
  status(): Promise<InstanceStatus>;
  terminate(): Promise<void>;
}

/** The subset of a Workflow binding this module needs. */
export interface JobWorkflowNamespace {
  get(id: string): Promise<JobWorkflowInstance>;
  create(options: {
    id?: string;
    params?: unknown;
  }): Promise<JobWorkflowInstance>;
}

export interface JobWorkflowSource {
  readonly HISTORY_IMPORT: JobWorkflowNamespace;
  readonly TRANSFER: JobWorkflowNamespace;
  readonly BACKUP: JobWorkflowNamespace;
  readonly MERGE: JobWorkflowNamespace;
}

/**
 * Which workflow runs each job kind.
 *
 * A restore is a transfer whose source is an uploaded archive (ARCHITECTURE
 * §7.3), so it shares `TRANSFER`. A `migrate` row can still exist from the
 * cutover (the contract keeps decoding it), but no build starts one now, so it
 * has no workflow.
 */
const workflowFor = (
  source: JobWorkflowSource,
  kind: JobKind,
): JobWorkflowNamespace | null => {
  switch (kind) {
    case "import":
      return source.HISTORY_IMPORT;
    case "transfer":
    case "restore":
      return source.TRANSFER;
    case "backup":
      return source.BACKUP;
    case "merge":
      return source.MERGE;
    case "migrate":
      return null;
  }
};

/** The declared failure for a job kind this build no longer starts. */
const noWorkflow = (kind: JobKind) =>
  new JobWorkflowFailed({
    message: `The ${kind} job kind is no longer supported.`,
  });

const alreadyStopped = (status: string): boolean =>
  status === "complete" ||
  status === "errored" ||
  status === "terminated" ||
  status === "unknown";

export class JobWorkflowFailed extends Schema.TaggedError<
  JobWorkflowFailed,
  { readonly brand: unique symbol }
>()("JobWorkflowFailed", {
  message: Schema.String,
}) {}

export interface JobWorkflowsShape {
  /** Starts the workflow for `kind`, with the job id as its instance id. */
  readonly start: (
    kind: JobKind,
    instanceId: string,
    params: JobJson,
  ) => Effect.Effect<void, JobWorkflowFailed>;
  /** Stops an instance; a finished instance is already stopped. */
  readonly terminate: (
    kind: JobKind,
    instanceId: string,
  ) => Effect.Effect<void, JobWorkflowFailed>;
}

export class JobWorkflows extends Context.Service<
  JobWorkflows,
  JobWorkflowsShape
>()("spotistats/jobs/JobWorkflows") {}

const failed = (action: string, cause: unknown) =>
  new JobWorkflowFailed({
    message: `${action}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const JobWorkflowsLive = (
  source: JobWorkflowSource,
): Layer.Layer<JobWorkflows> =>
  Layer.succeed(JobWorkflows, {
    start: (kind, instanceId, params) =>
      Effect.gen(function* () {
        const namespace = workflowFor(source, kind);

        if (namespace === null) return yield* noWorkflow(kind);

        yield* Effect.tryPromise({
          try: () => namespace.create({ id: instanceId, params }),
          catch: (cause) => failed(`Could not start the ${kind} workflow`, cause),
        });
      }),
    terminate: (kind, instanceId) =>
      Effect.gen(function* () {
        const namespace = workflowFor(source, kind);

        if (namespace === null) return;

        // `terminate()` rejects once the instance has finished, and a cancel
        // racing a successful finish is not an error. Asking first keeps the
        // expected case out of the error path.
        const instance = yield* Effect.tryPromise({
          try: () => namespace.get(instanceId),
          catch: (cause) =>
            failed(`Could not read the ${kind} workflow`, cause),
        });
        const status = yield* Effect.tryPromise({
          try: () => instance.status(),
          catch: (cause) =>
            failed(`Could not read the ${kind} workflow`, cause),
        });

        if (alreadyStopped(status.status)) return;

        yield* Effect.tryPromise({
          try: () => instance.terminate(),
          catch: (cause) =>
            failed(`Could not stop the ${kind} workflow`, cause),
        });
      }),
  });
