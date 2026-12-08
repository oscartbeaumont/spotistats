import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Option, Result, Schema } from "effect";

import { archiveFilename, type ArchiveCounts } from "~/api/archive";
import {
  BackupParams,
  backupDownloadPath,
  type BackupResult,
} from "~/api/backups";
import type { JobEvent } from "~/api/jobs";

import { DatabaseLive } from "../db";
import { Identities } from "../db/identities";
import { Jobs as JobsStore } from "../db/jobs";
import { CloudflareEnvLive, type Env } from "../env";
import { Flags } from "../flags";
import { musicServices } from "../services";
import { MusicServices } from "../services/registry";
import { IdentityTokens } from "../services/tokens";
import { UserStores, UserStoresLive } from "../userStore/client";
import {
  writeBackupArchive,
  type BackupHistorySource,
  type BackupProgress,
} from "./backupArchive";
import { gzipTextWriter, r2MultipartSink } from "./archiveWriter";
import { publishJobEvent } from "./jobPublisher";
import { makeConnectionProvider } from "./transferIo";

/**
 * A library backup streamed into R2 (T21, ARCHITECTURE §7.3).
 *
 * The job row and the JobHub carry the progress, exactly like a transfer. The
 * archive itself is one cached Workflow step: a retry starts a fresh
 * multipart upload, and a failed attempt aborts the half-written one so R2
 * never keeps a partial object under the job's key.
 */

interface FailureFields {
  readonly message?: unknown;
  readonly _tag?: unknown;
}

const isFailure = (value: unknown): value is FailureFields =>
  typeof value === "object" && value !== null;

const describe = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;

  if (isFailure(cause)) {
    const tag = typeof cause._tag === "string" ? cause._tag : null;
    const message = typeof cause.message === "string" ? cause.message : null;

    return message ?? tag ?? "unknown failure";
  }

  return String(cause);
};

class BackupWorkflowFailure extends Schema.TaggedError<
  BackupWorkflowFailure,
  { readonly brand: unique symbol }
>()("BackupWorkflowFailure", {
  message: Schema.String,
}) {}

/** The step result: plain JSON so Workflows can cache and replay it. */
type ArchiveStepResult =
  | {
      readonly status: "ok";
      readonly createdAt: string;
      readonly counts: ArchiveCounts;
      readonly bytes: number;
    }
  | { readonly status: "cancelled" };

export class BackupWorkflow extends WorkflowEntrypoint<Env> {
  private publish(jobId: string, event: JobEvent): Promise<void> {
    return publishJobEvent(this.env, jobId, event);
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<void> {
    const jobId = event.instanceId;
    const decoded = Schema.decodeUnknownOption(BackupParams)(event.payload);

    if (Option.isNone(decoded)) {
      await this.publish(jobId, {
        type: "failed",
        error: "This backup's parameters are not one this build can read.",
      });

      return;
    }

    const params = decoded.value;
    const env = this.env;
    const database = Layer.orDie(DatabaseLive(env.DB));
    const jobs = JobsStore.layer.pipe(Layer.provide(database));
    const identities = Identities.layer.pipe(Layer.provide(database));

    // Reading the row is itself a Workflow step: Workflows only retries steps,
    // so a bare read that hits a D1 outage would fail the instance without
    // ever publishing a terminal event.
    const readJob = (): Promise<{ readonly accountId: string } | null> =>
      step.do(
        "job",
        { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" } },
        async () => {
          const lookup = await Effect.runPromise(
            Effect.result(
              Effect.gen(function* () {
                const store = yield* JobsStore;

                return yield* store.byId(jobId);
              }).pipe(Effect.provide(jobs)),
            ),
          );

          if (Result.isFailure(lookup)) throw lookup.failure;

          return lookup.success === null
            ? null
            : { accountId: lookup.success.accountId };
        },
      );

    let job: { readonly accountId: string } | null;

    try {
      job = await readJob();
    } catch (failure) {
      // The step's retries ran out. Publish a terminal failure so the row does
      // not stay queued forever; the message is fixed because a D1 rejection
      // can carry internals.
      console.error(`Could not read the job for backup ${jobId}`, failure);

      await this.publish(jobId, {
        type: "failed",
        error: "This backup could not start because its job could not be read.",
      });

      return;
    }

    if (job === null) {
      await this.publish(jobId, {
        type: "failed",
        error: "This backup's job no longer exists.",
      });

      return;
    }

    const accountId = job.accountId;
    const flags = Flags.layer(env, accountId);
    const music = MusicServices.layer(musicServices(env)).pipe(
      Layer.provide(flags),
    );
    const tokens = IdentityTokens.layer().pipe(
      Layer.provide(music),
      Layer.provide(identities),
      Layer.provide(CloudflareEnvLive(env)),
    );
    const userStores = UserStoresLive.pipe(Layer.provide(CloudflareEnvLive(env)));

    const isCancelled = async (): Promise<boolean> => {
      try {
        const current = await Effect.runPromise(
          Effect.gen(function* () {
            const store = yield* JobsStore;

            return yield* store.byId(jobId);
          }).pipe(Effect.provide(jobs)),
        );

        return current?.status === "cancelled";
      } catch {
        // A failed read must not turn a cancelled job into a running one; the
        // next check runs again before the next playlist.
        return false;
      }
    };

    const publish = (jobEvent: JobEvent) => this.publish(jobId, jobEvent);
    const progress: BackupProgress = {
      phase: async (phase) => {
        await publish({ type: "phase", phase });
      },
      playlist: async (done, total, label) => {
        await publish({ type: "progress", done, total, label });
      },
      history: async (done, total) => {
        await publish({
          type: "progress",
          done,
          total,
          label: `${done.toLocaleString("en")} plays`,
        });
      },
    };

    const archiveKey = `backups/${accountId}/${jobId}.json.gz`;

    try {
      const result = await step.do<ArchiveStepResult>(
        "archive",
        {
          retries: { limit: 2, delay: "10 seconds", backoff: "exponential" },
          timeout: "30 minutes",
        },
        async () => {
          const program = Effect.gen(function* () {
            const identityStore = yield* Identities;
            const tokenStore = yield* IdentityTokens;
            const services = yield* MusicServices;
            const stores = yield* UserStores;
            const context = yield* Effect.context();

            const identity =
              (yield* identityStore.listByAccount(accountId)).find(
                (candidate) =>
                  candidate.service === params.service &&
                  candidate.status !== "revoked",
              ) ?? null;

            if (identity === null) {
              return yield* new BackupWorkflowFailure({
                message: `This account is not connected to ${params.service}.`,
              });
            }

            const service = yield* services.get(params.service);

            const library = Option.getOrNull(service.libraryRead);

            if (library === null) {
              return yield* new BackupWorkflowFailure({
                message: `${params.service} cannot read a library.`,
              });
            }

            // The total is read before the writer asks for it, so the progress
            // bar has a denominator from the first history page.
            const history: BackupHistorySource | null = params.include.history
              ? yield* Effect.tryPromise({
                  try: async () => {
                    const store = stores.forAccount(accountId);
                    const counts = await store.counts();

                    return {
                      total: Number(counts.canonicalPlays),
                      page: (cursor: number | null, limit: number) =>
                        store.exportPlays(cursor, limit),
                    };
                  },
                  catch: (cause) =>
                    new BackupWorkflowFailure({
                      message: `Could not read the account's history: ${describe(cause)}`,
                    }),
                })
              : null;

            const sink = r2MultipartSink(env.FILES, archiveKey);
            const writer = gzipTextWriter(sink);

            const abortOnFailure = <A, E>(effect: Effect.Effect<A, E>) =>
              effect.pipe(
                Effect.tapError((cause) =>
                  Effect.promise(() => writer.abort(cause)),
                ),
              );

            const outcome = yield* abortOnFailure(
              Effect.tryPromise({
                try: () =>
                  writeBackupArchive(
                    {
                      service: params.service,
                      displayName: identity.displayName,
                      include: params.include,
                      library,
                      connection: makeConnectionProvider(identity, () =>
                        Effect.runPromiseWith(context)(tokenStore.get(identity)),
                      ),
                      history,
                    },
                    writer,
                    progress,
                    isCancelled,
                  ),
                catch: (cause) =>
                  new BackupWorkflowFailure({ message: describe(cause) }),
              }),
            );

            if (outcome.status === "cancelled") {
              yield* Effect.promise(() => writer.abort());

              return { status: "cancelled" as const } satisfies ArchiveStepResult;
            }

            yield* abortOnFailure(
              Effect.tryPromise({
                try: () => writer.finish(),
                catch: (cause) =>
                  new BackupWorkflowFailure({ message: describe(cause) }),
              }),
            );

            return {
              status: "ok" as const,
              createdAt: outcome.createdAt,
              counts: outcome.counts,
              bytes: sink.size(),
            } satisfies ArchiveStepResult;
          });

          return Effect.runPromise(
            program.pipe(
              Effect.provide(
                Layer.mergeAll(
                  jobs,
                  identities,
                  tokens,
                  music,
                  flags,
                  userStores,
                ),
              ),
            ),
          );
        },
      );

      if (result.status === "cancelled") return;

      const backup: BackupResult = {
        service: params.service,
        filename: archiveFilename(params.service, result.createdAt),
        downloadUrl: backupDownloadPath(jobId),
        bytes: result.bytes,
        counts: result.counts,
      };

      await this.publish(jobId, { type: "done", result: backup });
    } catch (failure) {
      console.error(`Backup ${jobId} failed`, failure);

      await this.publish(jobId, {
        type: "failed",
        error: describe(failure),
      });
    }
  }
}
