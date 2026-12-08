import { Effect, Layer } from "effect";

import type { JobEvent } from "~/api/jobs";

import { DatabaseLive } from "../db";
import { Jobs as JobsStore, type FinishedJobStatus } from "../db/jobs";
import type { Env } from "../env";

/**
 * Sends a job event to its hub, with D1 as the fallback writer.
 *
 * A Workflow's progress must never fail the job, so a hub that cannot be
 * reached is logged. A terminal event is different: if the hub's mirror write
 * failed (or the hub was unreachable) the row would stay `running` forever, so
 * the terminal state is written to D1 directly as well. `finish` is idempotent,
 * which makes that a cheap replay when the mirror already succeeded.
 */

const terminalResult = (
  event: JobEvent,
): {
  readonly status: FinishedJobStatus;
  readonly resultJson: string | null;
  readonly error: string | null;
} | null => {
  switch (event.type) {
    case "done":
      return {
        status: "succeeded",
        resultJson: JSON.stringify(event.result),
        error: null,
      };
    case "failed":
      return event.reason === "cancelled"
        ? { status: "cancelled", resultJson: null, error: null }
        : { status: "failed", resultJson: null, error: event.error };
    default:
      return null;
  }
};

/** Writes a terminal event's outcome straight to the job row. */
const finishDirectly = async (
  env: Pick<Env, "DB">,
  jobId: string,
  event: JobEvent,
): Promise<void> => {
  const result = terminalResult(event);

  if (result === null) return;

  const database = Layer.orDie(DatabaseLive(env.DB));
  const jobs = JobsStore.layer.pipe(Layer.provide(database));

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* JobsStore;

        yield* store.finish(jobId, result, Date.now());
      }).pipe(Effect.provide(jobs)),
    );
  } catch (cause) {
    // Losing this write is what the nightly sweep and the JobHub alarm retry;
    // it must not turn the workflow's own run into a second failure.
    console.error(`Could not write the terminal state for ${jobId}`, cause);
  }
};

export const publishJobEvent = async (
  env: Pick<Env, "DB" | "JOB_HUB">,
  jobId: string,
  event: JobEvent,
): Promise<void> => {
  try {
    const namespace = env.JOB_HUB;
    const reply = await namespace
      .get(namespace.idFromName(jobId))
      .publish(event);

    // The hub stored and broadcast the snapshot, but D1 did not take it. The
    // hub retries through its alarm; the log is what makes the outage visible.
    if (reply.kind === "published" && reply.syncError !== null) {
      console.error(
        `Job ${jobId} could not mirror its ${event.type} event`,
        reply.syncError,
      );
    }
  } catch (cause) {
    console.error(`Could not publish ${event.type} for ${jobId}`, cause);
  } finally {
    // Runs even when the publish threw: a terminal job must not stay running
    // because its hub was briefly unreachable.
    await finishDirectly(env, jobId, event);
  }
};
