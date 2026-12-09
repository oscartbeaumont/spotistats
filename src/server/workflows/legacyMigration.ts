import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { DatabaseLive } from "../db";
import type { Env } from "../env";
import {
  describeFailure,
  isWorkflowAlreadyExists,
  MigrationFailure,
} from "../migration/errors";
import { listLegacyUserIds } from "../migration/legacy";
import { encodeRunReport } from "../migration/report";
import { LegacyMigrations } from "../migration/runs";
import {
  applyStartFailures,
  initialSchedulerState,
  migrationJobId,
  planCycle,
  type SchedulerState,
  type SlotOutcome,
} from "../migration/scheduler";

/**
 * The cutover coordinator (T37, MIGRATION.md step 10).
 *
 * It walks the legacy users, keeps at most eight `MigrateUserWorkflow`
 * instances running, and writes each cycle's progress to the run row the admin
 * endpoint reads. Every cycle is a single Workflow step, so a restart replays
 * the scheduler from its last stored state and never starts a user twice: the
 * instance id is derived from the run and the user, and `create` rejects an id
 * that already exists.
 */

export const LegacyMigrationPayload = Schema.Struct({
  runId: Schema.String,
  /** Re-run one user (MIGRATION.md's "fix and re-run that user only"). */
  only: Schema.optional(Schema.NullOr(Schema.String)),
});

export type LegacyMigrationPayload = typeof LegacyMigrationPayload.Type;

/** How long the coordinator waits between status checks. */
const pollInterval = "3 seconds";

/** The coordinator's output, and the last line the runbook quotes. */
export interface MigrationRunOutcome {
  readonly users: number;
  readonly usersDone: number;
  readonly usersFailed: number;
  readonly error: string | null;
}

/** The subset of a Workflow instance status this workflow reads. */
interface WorkflowStatus {
  readonly status: string;
  readonly error?: { readonly message: string };
  readonly output?: unknown;
}

const terminal = new Set(["errored", "terminated", "unknown"]);

const classify = (status: WorkflowStatus): SlotOutcome => {
  if (status.status === "complete") {
    return { kind: "done", report: status.output };
  }

  if (terminal.has(status.status)) {
    return {
      kind: "failed",
      error:
        status.error?.message ?? `The user workflow ended as ${status.status}.`,
    };
  }

  return { kind: "active" };
};

type CoordinatorLayers = LegacyMigrations | SqlClient;

const failureSummary = (state: SchedulerState): string | null => {
  const failures = state.results.filter((result) => result.status === "failed");

  if (failures.length === 0) return null;

  const first = failures[0];

  return `${failures.length} user(s) failed; first: ${first?.spotifyUserId ?? "unknown"} — ${first?.error ?? "no error recorded"}`;
};

export class LegacyMigrationWorkflow extends WorkflowEntrypoint<Env> {
  private layersCache: Layer.Layer<CoordinatorLayers> | null = null;

  private layers(): Layer.Layer<CoordinatorLayers> {
    if (this.layersCache !== null) return this.layersCache;

    const database = Layer.orDie(DatabaseLive(this.env.DB));
    const runs = LegacyMigrations.layer.pipe(Layer.provide(database));

    this.layersCache = Layer.mergeAll(runs, database);

    return this.layersCache;
  }

  private runEffect<A, E>(
    program: Effect.Effect<A, E, CoordinatorLayers>,
  ): Promise<A> {
    return Effect.runPromise(program.pipe(Effect.provide(this.layers())));
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<MigrationRunOutcome> {
    const payload = Option.getOrNull(
      Schema.decodeUnknownOption(LegacyMigrationPayload)(event.payload),
    );

    if (payload === null) {
      throw new Error("This migration payload is not one this build understands.");
    }

    const { runId, only } = payload;
    const env = this.env;
    let state: SchedulerState = initialSchedulerState;
    let users: ReadonlyArray<string> = [];
    let cycle = 0;

    try {
      users = await step.do(
        "plan",
        { retries: { limit: 3, delay: "5 seconds" } },
        () =>
          this.runEffect(
            Effect.gen(function* () {
              const sql = yield* SqlClient;
              const runs = yield* LegacyMigrations;
              const ids = yield* listLegacyUserIds(sql);
              const selected =
                only === undefined || only === null
                  ? ids
                  : ids.filter((id) => id === only);

              if (selected.length === 0) {
                return yield* new MigrationFailure({
                  message:
                    only === undefined || only === null
                      ? "There are no legacy users to migrate."
                      : `The legacy user ${only} does not exist.`,
                });
              }

              yield* runs.setTotal(runId, selected.length, Date.now());

              return selected;
            }),
          ),
      );

      for (;;) {
        state = await step.do(
          `cycle:${cycle}`,
          { retries: { limit: 3, delay: "5 seconds" } },
          async () => {
            const outcomes = new Map<string, SlotOutcome>();

            for (const spotifyUserId of state.active) {
              try {
                const instance = await env.MIGRATE_USER.get(
                  migrationJobId(runId, spotifyUserId),
                );

                outcomes.set(spotifyUserId, classify(await instance.status()));
              } catch {
                // A status read that failed says nothing about the user: keep
                // the slot occupied rather than starting a second instance.
                outcomes.set(spotifyUserId, { kind: "active" });
              }
            }

            const planned = planCycle(state, users, outcomes);
            const failures = new Map<string, string>();

            for (const spotifyUserId of planned.starts) {
              try {
                await env.MIGRATE_USER.create({
                  id: migrationJobId(runId, spotifyUserId),
                  params: { runId, spotifyUserId },
                });
              } catch (cause) {
                if (!isWorkflowAlreadyExists(cause)) {
                  failures.set(spotifyUserId, describeFailure(cause));
                }
              }
            }

            const next = applyStartFailures(planned.state, failures);
            const usersDone = next.results.filter(
              (result) => result.status === "succeeded",
            ).length;

            await this.runEffect(
              Effect.gen(function* () {
                const runs = yield* LegacyMigrations;

                yield* runs.setProgress(
                  runId,
                  {
                    usersTotal: users.length,
                    usersDone,
                    usersFailed: next.results.length - usersDone,
                    reportJson: encodeRunReport(next.results),
                  },
                  Date.now(),
                );
              }),
            );

            return next;
          },
        );

        const done =
          state.nextIndex >= users.length && state.active.length === 0;

        if (done) break;

        await step.sleep(`wait:${cycle}`, pollInterval);
        cycle += 1;
      }

      const usersDone = state.results.filter(
        (result) => result.status === "succeeded",
      ).length;
      const error = failureSummary(state);

      await step.do(
        "finish",
        { retries: { limit: 3, delay: "5 seconds" } },
        () =>
          this.runEffect(
            Effect.gen(function* () {
              const runs = yield* LegacyMigrations;

              yield* runs.finish(
                runId,
                {
                  status: error === null ? "succeeded" : "failed",
                  reportJson: encodeRunReport(state.results),
                  error,
                },
                Date.now(),
              );
            }),
          ),
      );

      return {
        users: state.results.length,
        usersDone,
        usersFailed: state.results.length - usersDone,
        error,
      };
    } catch (cause) {
      const message = describeFailure(cause);

      await step
        .do("record-run-failure", { retries: { limit: 3, delay: "5 seconds" } }, () =>
          this.runEffect(
            Effect.gen(function* () {
              const runs = yield* LegacyMigrations;

              yield* runs.finish(
                runId,
                {
                  status: "failed",
                  reportJson: encodeRunReport(state.results),
                  error: message,
                },
                Date.now(),
              );
            }),
          ),
        )
        .catch(() => undefined);

      throw cause;
    }
  }
}
