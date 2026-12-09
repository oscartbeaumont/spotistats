import { Effect, Schema } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api } from "~/api";
import { UpstreamError } from "~/api/errors";
import type { JobJson, JobRecord } from "~/api/jobs";

import { withAccount } from "../api";
import type { Job } from "../db/jobs";
import type { Env } from "../env";
import { originAllowed } from "../middleware-core";
import { JobHubs } from "./hub";
import { Jobs, decodeSnapshot } from "./jobs";

/**
 * The HTTP surface for jobs.
 *
 * Every route resolves the `ss_session` cookie and scopes the lookup to that
 * account: another account's job id answers 404, never 403, so the endpoints
 * do not reveal that a job exists.
 */

/** Reads a `*_json` column for the client; a corrupt row reads as null. */
const asJson = (text: string | null): JobJson => {
  if (text === null) return null;

  try {
    return Schema.decodeUnknownSync(Schema.Json)(JSON.parse(text));
  } catch {
    return null;
  }
};

/** The API shape of a job row; the imports group reuses it for its replies. */
export const toRecord = (job: Job, snapshot = decodeSnapshot(job.progressJson)): JobRecord => ({
  id: job.id,
  kind: job.kind,
  status: job.status,
  params: asJson(job.paramsJson),
  progress: snapshot,
  result: asJson(job.resultJson),
  error: job.error,
  resultSeen: job.resultSeen,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  finishedAt: job.finishedAt,
});

const notFound = () => Effect.fail(new HttpApiError.NotFound({}));

const hubFailure = (message: string, cause: unknown) => {
  // The cause stays in the Worker log: a Durable Object rejection can carry
  // internal ids, and the browser only needs the fixed sentence.
  console.error(message, cause);

  return new UpstreamError({
    service: "job-hub",
    message,
    status: null,
  });
};

export const JobGroupLive = (
  env: Pick<Env, "PUBLIC_ORIGIN" | "FLAGS_OVERRIDE">,
) => {
  // `FLAGS_OVERRIDE` exists only in development (T01), the same signal the
  // middleware uses to accept any localhost port.
  const isDevelopment = env.FLAGS_OVERRIDE !== undefined;

  return HttpApiBuilder.group(Api, "jobs", (handlers) =>
    handlers
      .handle("list", ({ request, query }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const requested = query.limit ?? 20;
            const limit = Number.isSafeInteger(requested)
              ? Math.max(1, Math.min(100, requested))
              : 20;

            const rows = yield* jobs.list(account.id, limit);

            return { jobs: rows.map((job) => toRecord(job)) };
          }),
        ),
      )
      .handle("get", ({ request, params }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const detail = yield* jobs.detailFor(account.id, params.id);

            if (detail === null) return yield* notFound();

            return toRecord(detail.job, detail.snapshot);
          }),
        ),
      )
      .handle("items", ({ request, params, query }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const job = yield* jobs.owned(account.id, params.id);

            if (job === null) return yield* notFound();

            const hubs = yield* JobHubs;
            const requested = query.limit ?? 100;
            const limit = Number.isSafeInteger(requested)
              ? Math.max(1, Math.min(500, requested))
              : 100;
            const cursor =
              query.cursor !== undefined &&
              Number.isSafeInteger(query.cursor) &&
              query.cursor >= 0
                ? query.cursor
                : null;

            const page = yield* Effect.tryPromise({
              try: () =>
                hubs.forJob(job.id).items({
                  status: query.status ?? null,
                  cursor,
                  limit,
                  order: query.order ?? "asc",
                }),
              catch: (cause) => hubFailure("Could not read the job's items", cause),
            });

            return page;
          }),
        ),
      )
      .handle("seen", ({ request, params }) =>
        Effect.gen(function* () {
          // A state change needs our own origin, the same rule cancel follows.
          if (
            !originAllowed(
              request.headers.origin ?? null,
              env.PUBLIC_ORIGIN,
              isDevelopment,
            )
          ) {
            return yield* new HttpApiError.Forbidden({});
          }

          return yield* withAccount(request, ({ account }) =>
            Effect.gen(function* () {
              const jobs = yield* Jobs;
              const job = yield* jobs.owned(account.id, params.id);

              // Another account's job is a 404, like every other job route.
              if (job === null) return yield* notFound();

              yield* jobs.markSeen(job.id);

              return toRecord({ ...job, resultSeen: true });
            }),
          );
        }),
      )
      .handle("cancel", ({ request, params }) =>
        Effect.gen(function* () {
          // A mutating request must come from our own origin (CSRF); the
          // session cookie alone is SameSite=Lax, which is not enough on its
          // own for a state change.
          if (
            !originAllowed(
              request.headers.origin ?? null,
              env.PUBLIC_ORIGIN,
              isDevelopment,
            )
          ) {
            return yield* new HttpApiError.Forbidden({});
          }

          return yield* withAccount(request, ({ account }) =>
            Effect.gen(function* () {
              const jobs = yield* Jobs;
              const job = yield* jobs.owned(account.id, params.id);

              if (job === null) return yield* notFound();

              return toRecord(yield* jobs.cancel(job));
            }),
          );
        }),
      ),
  );
};