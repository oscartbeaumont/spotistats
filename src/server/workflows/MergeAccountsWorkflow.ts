import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";

import { MergeJobParams } from "~/api/account";
import type { JobEvent } from "~/api/jobs";

import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Jobs as JobsRepo } from "../db/jobs";
import { Profiles } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { Usernames } from "../db/usernames";
import { CloudflareEnvLive, type Env } from "../env";
import { makeMergeIo } from "../merge/operations";
import { MergeFailure, runMergeAccounts, type MergeStep } from "../merge/plan";
import { UserStoresLive } from "../userStore/client";

/**
 * Merging one account into another (T22, ARCHITECTURE §5).
 *
 * The offer was verified when the job was created; this run does the moving.
 * It copies B's history into A while B's store still exists, hands over the
 * things that belong to the person (connections, jobs, maybe the username),
 * then deletes B's sessions, profile, history and finally the account row.
 *
 * The plan lives in `merge/plan.ts` so its ordering is testable; this class is
 * only the platform wiring: the Workflows step cache and the JobHub.
 */

/** The fields a tagged failure exposes; everything else is opaque. */
interface FailureFields {
  readonly message?: unknown;
  readonly _tag?: unknown;
}

const isFailure = (value: unknown): value is FailureFields =>
  typeof value === "object" && value !== null;

/** Turns a typed failure or a thrown value into a message a person can read. */
const describe = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;

  if (isFailure(cause)) {
    const tag = typeof cause._tag === "string" ? cause._tag : null;
    const message =
      typeof cause.message === "string" ? cause.message : null;

    return message ?? tag ?? "unknown failure";
  }

  return String(cause);
};

export class MergeAccountsWorkflow extends WorkflowEntrypoint<Env> {
  /**
   * Sends one event to the job's hub. Progress must never fail the merge: a
   * hub that cannot be reached is logged, and the next event carries the
   * current state anyway.
   */
  private async publish(jobId: string, event: JobEvent): Promise<void> {
    try {
      const namespace = this.env.JOB_HUB;

      await namespace.get(namespace.idFromName(jobId)).publish(event);
    } catch (cause) {
      console.error(`Could not publish ${event.type} for ${jobId}`, cause);
    }
  }

  private program(
    jobId: string,
    params: MergeJobParams,
    step: WorkflowStep,
  ): Effect.Effect<void, MergeFailure> {
    const env = this.env;
    // Opening D1 cannot fail for a reason the job could act on; a layer
    // construction failure is a deployment defect, not a failed merge.
    const database = Layer.orDie(DatabaseLive(env.DB));
    const repositories = Layer.mergeAll(
      Accounts.layer,
      Identities.layer,
      JobsRepo.layer,
      Profiles.layer,
      Sessions.layer,
      Usernames.layer,
    ).pipe(Layer.provide(database));
    const stores = UserStoresLive.pipe(Layer.provide(CloudflareEnvLive(env)));
    const layer = Layer.mergeAll(repositories, stores);

    /**
     * The platform step, with a bounded retry for transient failures. A run
     * that dies (a Worker restart, a deploy) is replayed by Workflows, and
     * every finished step returns its cached result instead of moving the same
     * plays, identities or rows again.
     */
    const workflowStep: MergeStep = {
      do: (name, run) =>
        Effect.tryPromise({
          try: () =>
            step.do(
              name,
              {
                retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
              },
              () => Effect.runPromise(run()),
            ),
          catch: (cause) =>
            new MergeFailure({
              message: `${name}: ${describe(cause)}`,
            }),
        }),
    };

    // A hub that cannot be reached is logged rather than failing the merge.
    const publish = (event: JobEvent) =>
      Effect.tryPromise({
        try: () => this.publish(jobId, event),
        catch: () => undefined,
      }).pipe(Effect.ignore);

    return Effect.gen(function* () {
      const io = yield* makeMergeIo({
        survivorAccountId: params.survivorAccountId,
        mergedAccountId: params.mergedAccountId,
      });

      return yield* runMergeAccounts({ ...io, publish }, workflowStep).pipe(
        Effect.asVoid,
      );
    }).pipe(Effect.provide(layer));
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<void> {
    const params = Option.getOrNull(
      Schema.decodeUnknownOption(MergeJobParams)(event.payload),
    );

    if (params === null) {
      await this.publish(event.instanceId, {
        type: "failed",
        error: "This merge job is not one this build can run.",
      });

      return;
    }

    try {
      await Effect.runPromise(
        this.program(event.instanceId, params, step),
      );
    } catch (failure) {
      console.error(`Account merge ${event.instanceId} failed`, failure);

      await this.publish(event.instanceId, {
        type: "failed",
        error: describe(failure),
      });
    }
  }
}
