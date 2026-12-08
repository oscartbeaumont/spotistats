import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";

import type { JobEvent } from "~/api/jobs";
import { TransferParams } from "~/api/transfers";

import { DatabaseLive } from "../db";
import { Identities } from "../db/identities";
import { Jobs as JobsStore } from "../db/jobs";
import { MatchCache } from "../db/matchCache";
import { CloudflareEnvLive, type Env } from "../env";
import { Flags } from "../flags";
import { Matcher } from "../matching/matcher";
import { musicServices } from "../services";
import { MusicServices } from "../services/registry";
import { IdentityTokens } from "../services/tokens";
import {
  createTransferIo,
  makeConnectionProvider,
  type ServiceSource,
  type TransferTarget,
} from "./transferIo";
import { runTransfer, type TransferStep } from "./transferRun";

/**
 * A library transfer (ARCHITECTURE §7.2, T20).
 *
 * The run is a sequence of cached Workflow steps: read pages, match 50 tracks
 * at a time, optionally wait for a person's review, write idempotent batches,
 * finish. All of the ordering and retry logic lives in `transferRun.ts`; this
 * class only resolves the account's connections and supplies the platform
 * pieces, so a test can run the same orchestration with fake services.
 */

/** The fields a tagged failure exposes; everything else is opaque. */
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
    const message =
      typeof cause.message === "string" ? cause.message : null;

    return message ?? tag ?? "unknown failure";
  }

  return String(cause);
};

class TransferWorkflowFailure extends Schema.TaggedError<
  TransferWorkflowFailure,
  { readonly brand: unique symbol }
>()("TransferWorkflowFailure", {
  message: Schema.String,
}) {}

export class TransferWorkflow extends WorkflowEntrypoint<Env> {
  /** Progress must never fail the job; the next event carries current state. */
  private async publish(jobId: string, event: JobEvent): Promise<void> {
    try {
      const namespace = this.env.JOB_HUB;

      await namespace.get(namespace.idFromName(jobId)).publish(event);
    } catch (cause) {
      console.error(`Could not publish ${event.type} for ${jobId}`, cause);
    }
  }

  /** Adapts Cloudflare's step object to the small surface the runner uses. */
  private step(step: WorkflowStep): TransferStep {
    const doStep = <A extends Rpc.Serializable<A>>(
      name: string,
      run: () => Promise<A>,
    ): Promise<A> =>
      step.do(
        name,
        {
          retries: {
            limit: 3,
            delay: "5 seconds",
            backoff: "exponential",
          },
          timeout: "10 minutes",
        },
        run,
      );

    return {
      // The runner's step values are always JSON data; the platform type
      // encodes that as an RPC-serialisable constraint on its generic.
      do: doStep as TransferStep["do"],
      sleep: (name, durationMs) => step.sleep(name, durationMs),
      waitForEvent: <T>(
        name: string,
        options: { readonly type: string; readonly timeout?: string | number },
      ) =>
        step.waitForEvent(name, {
          type: options.type,
          timeout: options.timeout as WorkflowSleepDuration | undefined,
        }) as Promise<T>,
    };
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<void> {
    const decoded = Schema.decodeUnknownOption(TransferParams)(event.payload);

    if (Option.isNone(decoded)) {
      await this.publish(event.instanceId, {
        type: "failed",
        error: "This transfer's parameters are not one this build can read.",
      });

      return;
    }

    const params = decoded.value;
    const env = this.env;
    const database = Layer.orDie(DatabaseLive(env.DB));
    const jobs = JobsStore.layer.pipe(Layer.provide(database));
    const identities = Identities.layer.pipe(Layer.provide(database));

    const job = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* JobsStore;

        return yield* store.byId(event.instanceId);
      }).pipe(Effect.provide(jobs)),
    ).catch(() => null);

    if (job === null) {
      await this.publish(event.instanceId, {
        type: "failed",
        error: "This transfer's job no longer exists.",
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
    const matcher = Matcher.layer().pipe(
      Layer.provide(music),
      Layer.provide(MatchCache.layer.pipe(Layer.provide(database))),
    );

    const isCancelled = async (): Promise<boolean> => {
      try {
        const current = await Effect.runPromise(
          Effect.gen(function* () {
            const store = yield* JobsStore;

            return yield* store.byId(event.instanceId);
          }).pipe(Effect.provide(jobs)),
        );

        return current?.status === "cancelled";
      } catch {
        // A failed read must not turn a cancelled job into a running one; the
        // next write step checks again.
        return false;
      }
    };

    const writeReport = async (csv: string): Promise<string | null> => {
      try {
        const key = `backups/${accountId}/${event.instanceId}-report.csv`;

        await env.FILES.put(key, csv, {
          httpMetadata: { contentType: "text/csv; charset=utf-8" },
        });

        return `/api/jobs/${event.instanceId}/report`;
      } catch (cause) {
        console.error(
          `Could not write the transfer report for ${event.instanceId}`,
          cause,
        );

        return null;
      }
    };

    const stepRunner = this.step(step);
    const publish = (jobEvent: JobEvent) => this.publish(event.instanceId, jobEvent);

    const program = Effect.gen(function* () {
      const identityStore = yield* Identities;
      const tokenStore = yield* IdentityTokens;
      const services = yield* MusicServices;
      const matcherService = yield* Matcher;
      const context = yield* Effect.context();

      const allIdentities = yield* identityStore.listByAccount(accountId);
      const find = (service: string) =>
        allIdentities.find(
          (identity) =>
            identity.service === service && identity.status !== "revoked",
        ) ?? null;

      const targetIdentity = find(params.target);

      if (targetIdentity === null) {
        return yield* new TransferWorkflowFailure({
            message: `This account is not connected to ${params.target}.`,
          });
      }

      const targetService = yield* services.get(params.target);

      if (Option.isNone(targetService.libraryWrite)) {
        return yield* new TransferWorkflowFailure({
            message: `${params.target} cannot write a library.`,
          });
      }

      const target: TransferTarget = {
        service: targetService,
        connection: makeConnectionProvider(targetIdentity, () =>
          Effect.runPromiseWith(context)(tokenStore.get(targetIdentity)),
        ),
      };

      let source: ServiceSource | { kind: "archive" } = { kind: "archive" };

      // A retry writes rows the earlier job already matched; it never reads the
      // source again, so a source connection that has since gone away must not
      // block it.
      if (params.retry === undefined && params.source.type === "service") {
        const sourceIdentity = find(params.source.service);

        if (sourceIdentity === null) {
          return yield* new TransferWorkflowFailure({
              message: `This account is not connected to ${params.source.service}.`,
            });
        }

        const sourceService = yield* services.get(params.source.service);

        if (Option.isNone(sourceService.libraryRead)) {
          return yield* new TransferWorkflowFailure({
              message: `${params.source.service} cannot read a library.`,
            });
        }

        source = {
          kind: "service",
          service: params.source.service,
          library: sourceService.libraryRead.value,
          connection: makeConnectionProvider(sourceIdentity, () =>
            Effect.runPromiseWith(context)(tokenStore.get(sourceIdentity)),
          ),
          selection: params.items,
        };
      }

      const snapshotPrefix = `transfers/${accountId}/${event.instanceId}/`;
      const snapshots = {
        put: async (key: string, value: unknown) => {
          await env.FILES.put(key, JSON.stringify(value), {
            httpMetadata: { contentType: "application/json" },
          });
        },
        get: async (key: string) => {
          const object = await env.FILES.get(key);

          return object === null ? undefined : object.json<Schema.Json>();
        },
        cleanup: async () => {
          let cursor: string | undefined;

          do {
            const listed = await env.FILES.list({
              prefix: snapshotPrefix,
              cursor,
            });

            await Promise.all(
              listed.objects.map((object) => env.FILES.delete(object.key)),
            );

            cursor = listed.truncated ? listed.cursor : undefined;
          } while (cursor !== undefined);
        },
      };

      const io = createTransferIo({
        jobId: event.instanceId,
        accountId,
        snapshots,
        step: stepRunner,
        publish,
        storeItems: async (items) => {
          const namespace = env.JOB_HUB;
          const hub = namespace.get(namespace.idFromName(event.instanceId));

          await hub.putItemRows(items);
        },
        source:
          source.kind === "archive"
            ? {
                kind: "archive",
                bucket: env.FILES,
                accountId,
                uploadId:
                  params.source.type === "archive"
                    ? params.source.uploadId
                    : "",
                selection: params.items,
              }
            : source,
        target,
        matcher: matcherService,
        isCancelled,
        writeReport,
      });

      return yield* Effect.tryPromise({
        try: () =>
          runTransfer(io, {
            accountId,
            jobId: event.instanceId,
            params,
          }),
        catch: (cause) =>
          new TransferWorkflowFailure({ message: describe(cause) }),
      });
    });

    try {
      const outcome = await Effect.runPromise(
        program.pipe(
          Effect.provide(
            Layer.mergeAll(music, tokens, matcher, identities, flags),
          ),
        ),
      );

      if (outcome.status === "failed") {
        // The runner already published the failure, so this only logs it.
        console.error(`Transfer ${event.instanceId} failed`, outcome.error);
      }
    } catch (failure) {
      console.error(`Transfer ${event.instanceId} failed`, failure);

      await this.publish(event.instanceId, {
        type: "failed",
        error: describe(failure),
      });
    }
  }
}