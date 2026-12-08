import { Effect, Option, Schema } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api } from "~/api";
import { UpstreamError } from "~/api/errors";
import {
  CreateImport,
  importSources,
  type ImportResult,
  type LastfmBackfillJob,
} from "~/api/imports";
import type { JobEvent, JobJson } from "~/api/jobs";
import { isTerminal } from "~/lib/jobs";

import { withAccount } from "../api";
import { Identities } from "../db/identities";
import type { Env } from "../env";
import { Flags, serviceFlagKey } from "../flags";
import { toRecord } from "../jobs/api";
import { JobHubs } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { UserStores } from "../userStore/client";

/**
 * The server half of a file import.
 *
 * The browser parses and batches; this side checks the job belongs to the
 * caller, writes the batch to their UserStore and publishes progress through
 * JobHub. D1 remains the source of truth for status, so a closed tab and a
 * resumed upload both come back to the same row.
 */

/** An internal wrapper so the RPC's cause stays typed until it is logged. */
class ImportRpcFailed extends Schema.TaggedError<
  ImportRpcFailed,
  { readonly brand: unique symbol }
>()("ImportRpcFailed", {
  message: Schema.String,
  cause: Schema.String,
}) {}

/**
 * Runs one RPC and turns a rejection into the declared 502.
 *
 * The cause goes to the Worker log; the response carries only the action.
 * A Durable Object rejection can name internal ids or SQL, and a file import
 * only needs to know which step failed.
 */
const attempt = <A>(
  service: string,
  action: string,
  run: () => PromiseLike<A>,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new ImportRpcFailed({
        message: action,
        cause: cause instanceof Error ? cause.message : String(cause),
      }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`${error.message}: ${error.cause}`),
    ),
    Effect.mapError(
      (error) =>
        new UpstreamError({
          service,
          message: error.message,
          status: null,
        }),
    ),
  );

/** The job's stored params, or null for a row this build did not write. */
const decodeParams = (json: string): CreateImport | null => {
  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(CreateImport)(JSON.parse(json)),
    );
  } catch {
    return null;
  }
};

const notFound = () => new HttpApiError.NotFound({});

/**
 * Moves the job to running and reports how far through the file the client is.
 *
 * A hub that cannot be reached must not fail the batch: the plays are already
 * in the UserStore, and the next batch publishes progress again. The label
 * names the rows the server just handled, which is what a person sees.
 */
const publishProgress = (
  jobId: string,
  payload: { readonly bytesRead: number; readonly bytesTotal: number },
  checked: number,
) =>
  Effect.gen(function* () {
    const hubs = yield* JobHubs;
    const event: JobEvent = {
      type: "progress",
      done: payload.bytesRead,
      total: payload.bytesTotal,
      label: `${checked.toLocaleString("en")} plays checked`,
    };

    // Progress is best effort: the plays are already stored, and the next
    // batch publishes again. `attempt` logs the cause before it is ignored.
    yield* attempt("job-hub", "Could not publish the import progress", () =>
      hubs.forJob(jobId).publish(event),
    ).pipe(Effect.catchTag("UpstreamError", () => Effect.void));
  });

export const ImportGroupLive = (
  env: Pick<Env, "FLAGS" | "FLAGS_OVERRIDE">,
) =>
  HttpApiBuilder.group(Api, "imports", (handlers) =>
    handlers
      .handle("create", ({ request, payload }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const flags = yield* Flags;

            // A disabled feature hides its routes rather than answering 403:
            // the client should not be able to tell a dark feature from a
            // missing one (ARCHITECTURE §9).
            if (!(yield* flags.isEnabled("feature-file-imports"))) {
              return yield* notFound();
            }

            if (
              (payload.kind === "csv" && payload.mapping === undefined) ||
              (payload.kind !== "csv" && payload.mapping !== undefined)
            ) {
              return yield* new HttpApiError.BadRequest({});
            }

            const jobs = yield* Jobs;
            // The params are the contract's own decoded payload; JSON stores
            // them without losing a field.
            // oxlint-disable-next-line quality/no-chained-type-assertions -- the endpoint schema validated this payload and it is JSON-shaped
            const params = payload as unknown as JobJson;

            return toRecord(
              yield* jobs.create({
                accountId: account.id,
                kind: "import",
                params,
              }),
            );
          }).pipe(Effect.provide(Flags.layer(env, account.id))),
        ),
      )
      .handle("lastfmBackfill", ({ request, payload }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const flags = yield* Flags;

            // A service whose flag is off is indistinguishable from one this
            // build does not ship (ARCHITECTURE §9).
            if (!(yield* flags.isEnabled(serviceFlagKey("lastfm")))) {
              return yield* notFound();
            }

            const identities = yield* Identities;
            const connections = (yield* identities.listByAccount(account.id))
              .filter(
                (identity) =>
                  identity.service === "lastfm" && identity.status !== "revoked",
              );
            const identity =
              payload.identityId === undefined
                ? (connections[0] ?? null)
                : (connections.find(
                    (candidate) => candidate.id === payload.identityId,
                  ) ?? null);

            if (identity === null) return yield* notFound();

            const jobs = yield* Jobs;
            const params = {
              kind: "lastfm-backfill",
              identityId: identity.id,
            } satisfies LastfmBackfillJob;

            return toRecord(
              yield* jobs.create({
                accountId: account.id,
                kind: "import",
                params,
              }),
            );
          }).pipe(Effect.provide(Flags.layer(env, account.id))),
        ),
      )
      .handle("batches", ({ request, params, payload }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const job = yield* jobs.owned(account.id, params.jobId);

            if (job === null || job.kind !== "import") {
              return yield* notFound();
            }

            if (isTerminal(job.status)) {
              return yield* new HttpApiError.Conflict({});
            }

            const importParams = decodeParams(job.paramsJson);

            if (importParams === null) {
              return yield* new HttpApiError.Conflict({});
            }

            const stores = yield* UserStores;
            const result = yield* attempt(
              "user-store",
              "Could not write the imported plays",
              () =>
                stores.forAccount(account.id).ingest({
                  source: importSources[importParams.kind],
                  plays: payload.plays,
                }),
            );

            yield* publishProgress(job.id, payload, payload.plays.length);

            return {
              index: payload.index,
              inserted: result.inserted,
              duplicates: result.duplicates,
              skipped: result.skipped,
            };
          }),
        ),
      )
      .handle("complete", ({ request, params, payload }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const job = yield* jobs.owned(account.id, params.jobId);

            if (job === null || job.kind !== "import") {
              return yield* notFound();
            }

            const current = yield* jobs.detailFor(account.id, job.id);

            if (current === null) return yield* notFound();

            // A retried complete after success is not an error; the client may
            // have lost the response. Any other terminal state stays closed.
            if (isTerminal(job.status)) {
              if (job.status === "succeeded") {
                return toRecord(current.job, current.snapshot);
              }

              return yield* new HttpApiError.Conflict({});
            }

            const event: JobEvent = payload.ok
              ? {
                  type: "done",
                  result: {
                    batches: payload.batches,
                    inserted: payload.inserted,
                    duplicates: payload.duplicates,
                    skipped: payload.skipped,
                  } satisfies ImportResult,
                }
              : { type: "failed", error: payload.error };

            const hubs = yield* JobHubs;

            yield* attempt("job-hub", "Could not finish the import job", () =>
              hubs.forJob(job.id).publish(event),
            );

            const finished = yield* jobs.detailFor(account.id, job.id);

            if (finished === null) return yield* notFound();

            return toRecord(finished.job, finished.snapshot);
          }),
        ),
      ),
  );