import { Effect, Schema } from "effect";

import type { JobEvent } from "~/api/jobs";

import type { HistoryPlay } from "../model";

/**
 * The Last.fm backfill as a run of cached Workflow steps (ARCHITECTURE §7.4).
 *
 * Two properties matter more than the paging itself. Each page is its own
 * `step.do`, so a run that dies half way resumes with every finished page
 * served from the workflow's step cache instead of being fetched and ingested
 * again. And every write is keyed by the play's `sourcePlayId`, so even a page
 * that has to be retried cannot duplicate a scrobble.
 *
 * This module holds the order of operations; the workflow supplies the real
 * step and the I/O, and the tests supply a caching step and fakes.
 */

export class BackfillFailure extends Schema.TaggedError<
  BackfillFailure,
  { readonly brand: unique symbol }
>()("BackfillFailure", {
  message: Schema.String,
  /**
   * The declared failure this was mapped from, when there was one.
   *
   * The workflow acts on the tag (an invalid session is marked
   * `reauth_required`), and a message substring would be a fragile stand-in.
   */
  tag: Schema.optional(Schema.String),
}) {}

export interface BackfillCounts {
  readonly inserted: number;
  readonly duplicates: number;
  readonly skipped: number;
}

/** The first page, read only to learn how many pages exist. */
export interface BackfillPlan {
  readonly totalPages: number;
  readonly total: number;
  /** The newest scrobble in seconds; the cursor an incremental sync resumes from. */
  readonly newestUts: number | null;
  /**
   * The fixed upper bound, in seconds, for every page read.
   *
   * Last.fm's page 1 is always the newest scrobbles, so reading by page number
   * without an upper bound lets each new scrobble shift items onto a page that
   * has already been read or cached. Pinning `to` at the probe time keeps the
   * page numbering stable for the whole run and every replay.
   */
  readonly to: number;
}

export interface BackfillIo {
  // oxlint-disable-next-line effecttsgo/lazy-effect -- reading a page is an effectful call, not a reusable value
  readonly firstPage: () => Effect.Effect<BackfillPlan, BackfillFailure>;
  readonly page: (
    page: number,
    to: number,
  ) => Effect.Effect<{ readonly plays: readonly HistoryPlay[] }, BackfillFailure>;
  readonly ingest: (
    plays: readonly HistoryPlay[],
  ) => Effect.Effect<BackfillCounts, BackfillFailure>;
  /** Best effort: a hub that cannot be reached must not fail the import. */
  readonly publish: (event: JobEvent) => Effect.Effect<void>;
  /** Stores the cursor, or leaves the old one when there is nothing newer. */
  readonly advance: (cursor: string | null) => Effect.Effect<void, BackfillFailure>;
}

/**
 * One cached step.
 *
 * The workflow's step retries a page a few times before giving up; a replay of
 * the whole run returns finished steps' results without running them.
 */
export interface BackfillStep {
  /**
   * The platform's step cache keys on the name, so a replayed run returns the
   * finished step's value without running it again. `A` is the platform's
   * serializable subset because the value is stored between attempts.
   */
  readonly do: <A extends Rpc.Serializable<A>>(
    name: string,
    run: () => Effect.Effect<A, BackfillFailure>,
  ) => Effect.Effect<A, BackfillFailure>;
}

export interface BackfillResult extends BackfillCounts {
  readonly pages: number;
  readonly total: number;
  readonly cursor: string | null;
}

const emptyCounts = (): BackfillCounts => ({
  inserted: 0,
  duplicates: 0,
  skipped: 0,
});

const add = (total: BackfillCounts, page: BackfillCounts): BackfillCounts => ({
  inserted: total.inserted + page.inserted,
  duplicates: total.duplicates + page.duplicates,
  skipped: total.skipped + page.skipped,
});

export const runBackfill = (
  io: BackfillIo,
  step: BackfillStep,
): Effect.Effect<BackfillResult, BackfillFailure> =>
  Effect.gen(function* () {
    yield* io.publish({ type: "phase", phase: "backfill" });

    // Page 1 is the newest scrobbles, so its counts say where the oldest page
    // is. Its plays are not ingested here: the walk below ends on page 1, and
    // reading it in order there keeps the per-page steps uniform.
    const plan = yield* step.do("lastfm-pages", io.firstPage);
    let counts = emptyCounts();
    let processed = 0;

    for (let page = plan.totalPages; page >= 1; page--) {
      const result = yield* step.do(`lastfm-page-${page}`, () =>
        Effect.gen(function* () {
          const read = yield* io.page(page, plan.to);
          const written = yield* io.ingest(read.plays);

          return { ...written, plays: read.plays.length };
        }),
      );

      counts = add(counts, result);
      processed += 1;

      yield* io.publish({
        type: "progress",
        done: processed,
        total: plan.totalPages,
        label: `Page ${processed} of ${plan.totalPages}`,
      });
    }

    const cursor = plan.newestUts === null ? null : String(plan.newestUts);

    yield* io.advance(cursor);

    const result: BackfillResult = {
      ...counts,
      pages: processed,
      total: plan.total,
      cursor,
    };

    // Spelled out as a JSON record because the job contract's result is a
    // `Schema.Json`; a typed interface does not carry an index signature.
    const jobResult = {
      inserted: result.inserted,
      duplicates: result.duplicates,
      skipped: result.skipped,
      pages: result.pages,
      total: result.total,
      cursor: result.cursor,
    } satisfies Schema.Json;

    yield* io.publish({ type: "done", result: jobResult });

    return result;
  });
