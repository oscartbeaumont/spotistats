import { Effect } from "effect";

import { UpstreamError } from "~/api";

/**
 * The repositories' single failure type.
 *
 * Everything under `src/server/db` talks to D1, and D1 failures are upstream
 * failures as far as the API is concerned, so the repositories reuse the
 * declared `UpstreamError` that `insights.ts` and `tracking.ts` already
 * raise. Keeping one vocabulary means the HTTP layer maps every database
 * failure with one rule.
 */
export const databaseError =
  (message: string) => (cause: { readonly message: string }) =>
    new UpstreamError({
      service: "database",
      message: `${message}: ${cause.message}`,
      status: null,
    });

/**
 * Unwraps the row of an `INSERT … RETURNING` or `UPDATE … RETURNING`.
 *
 * Every write in these repositories returns the row it touched. No rows means
 * the row vanished between two statements, which is a bug rather than user
 * input, so it surfaces as a declared error instead of an `undefined`.
 */
export const firstRow =
  <A>(message: string) =>
  (rows: ReadonlyArray<A>): Effect.Effect<A, UpstreamError> =>
    rows[0] === undefined
      ? Effect.fail(
          new UpstreamError({ service: "database", message, status: null }),
        )
      : Effect.succeed(rows[0]);
