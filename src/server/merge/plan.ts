import { Effect, Schema } from "effect";

import type { JobEvent } from "~/api/jobs";

/**
 * The account merge as a run of cached Workflow steps (T22, ARCHITECTURE §5).
 *
 * The order matters: the connections move first (so a sync during the copy
 * writes into the survivor instead of the store about to be deleted), history
 * is copied while the source store still exists, then everything that belongs
 * to the merged account is either handed to the survivor or deleted. Every
 * step is a `step.do`, so a run that dies half way resumes with the finished
 * work served from the workflow's step cache, and every copy is keyed by the
 * play's own `sourcePlayId`, so a retried page cannot duplicate a listen.
 *
 * This module holds the order of operations; the workflow supplies the real
 * step and the repositories, and the tests supply a caching step and fakes.
 */

/** A step of the merge failed; the message is what the job page shows. */
export class MergeFailure extends Schema.TaggedError<
  MergeFailure,
  { readonly brand: unique symbol }
>()("MergeFailure", {
  message: Schema.String,
}) {}

/** Where a merged account's username ended up. */
export type UsernameOutcome =
  /** A had no name, so B's name became A's. */
  | "moved"
  /** A already had a name, so B's is held for 30 days (ARCHITECTURE §11). */
  | "held"
  /** B had no active name. */
  | "none";

/** One page of B's history, after dedupe decided how its rows landed in A. */
export interface MergePage {
  readonly nextCursor: number | null;
  readonly inserted: number;
  readonly duplicates: number;
  readonly skipped: number;
}

/**
 * Everything the plan needs, with the account ids already bound.
 *
 * `copyPage` reads one page from B and writes it to A in the same step: the
 * play ids make the write idempotent, so a retried step re-reads and gets
 * `skipped` for everything it already wrote.
 */
export interface MergeIo {
  /** Both accounts still exist and are different. */
  readonly verify: Effect.Effect<void, MergeFailure>;
  /** Every play row in B, duplicates included, for the progress total. */
  readonly countPlays: Effect.Effect<number, MergeFailure>;
  readonly copyPage: (
    cursor: number | null,
  ) => Effect.Effect<MergePage, MergeFailure>;
  readonly moveIdentities: Effect.Effect<number, MergeFailure>;
  readonly moveJobs: Effect.Effect<number, MergeFailure>;
  readonly deleteSessions: Effect.Effect<number, MergeFailure>;
  readonly settleUsername: Effect.Effect<UsernameOutcome, MergeFailure>;
  readonly deleteProfile: Effect.Effect<boolean, MergeFailure>;
  readonly deleteHistory: Effect.Effect<void, MergeFailure>;
  readonly deleteAccount: Effect.Effect<boolean, MergeFailure>;
  /** Best effort: a hub that cannot be reached must not fail the merge. */
  readonly publish: (event: JobEvent) => Effect.Effect<void>;
}

/** One cached step; the platform caches a finished step's value by its name. */
export interface MergeStep {
  readonly do: <A extends Rpc.Serializable<A>>(
    name: string,
    run: () => Effect.Effect<A, MergeFailure>,
  ) => Effect.Effect<A, MergeFailure>;
}

/** The job result, spelled as JSON because that is what `jobs.result_json` holds. */
export interface MergeResult {
  readonly inserted: number;
  readonly duplicates: number;
  readonly skipped: number;
  readonly pages: number;
  readonly identities: number;
  readonly jobs: number;
  readonly sessions: number;
  readonly username: UsernameOutcome;
}

export const runMergeAccounts = (
  io: MergeIo,
  step: MergeStep,
): Effect.Effect<MergeResult, MergeFailure> =>
  Effect.gen(function* () {
    yield* io.publish({ type: "phase", phase: "merge" });

    // Fail before moving anything when the other account vanished since the
    // offer was signed: a half merge is worse than a refused one.
    yield* step.do("merge-check", () => io.verify);

    const total = yield* step.do("merge-count", () => io.countPlays);

    // Move the connections before copying. A sync that starts after this
    // writes straight into A; one that runs during a multi-page copy would
    // otherwise land in B's store after its page was read, and `merge-history`
    // would delete it while the moved identity's cursor had already passed it.
    // The copy below still reads B through to its last id, so anything written
    // before the move is copied.
    const identities = yield* step.do("merge-identities", () =>
      io.moveIdentities,
    );

    let cursor: number | null = null;
    let inserted = 0;
    let duplicates = 0;
    let skipped = 0;
    let pages = 0;

    // Copy one page per step, including the empty first page when B has no
    // history: the loop's shape must not depend on the count read above,
    // because a play can land between the count and the first export.
    do {
      const page = yield* step.do(`merge-plays-${pages}`, () =>
        io.copyPage(cursor),
      );

      inserted += page.inserted;
      duplicates += page.duplicates;
      skipped += page.skipped;
      cursor = page.nextCursor;
      pages += 1;

      const handled = inserted + duplicates + skipped;

      yield* io.publish({
        type: "progress",
        done: Math.min(handled, total),
        total,
        label:
          total === 0
            ? "No history to copy"
            : `Copied ${Math.min(handled, total).toLocaleString("en")} of ${total.toLocaleString("en")} plays`,
      });
    } while (cursor !== null);

    const jobs = yield* step.do("merge-jobs", () => io.moveJobs);
    const sessions = yield* step.do("merge-sessions", () => io.deleteSessions);
    const username = yield* step.do("merge-username", () => io.settleUsername);

    // The profile goes before the account so its public settings never linger
    // on a name that is about to be held or handed over.
    yield* step.do("merge-profile", () => io.deleteProfile);

    // The store is deleted before its account row, so a failure leaves an
    // account that can be merged again rather than an orphaned database.
    yield* step.do("merge-history", () => io.deleteHistory);

    yield* step.do("merge-account", () => io.deleteAccount);

    const result = {
      inserted,
      duplicates,
      skipped,
      pages,
      identities,
      jobs,
      sessions,
      username,
    } satisfies MergeResult;

    // The hub mirrors a terminal event into the job row, so this is what marks
    // the job succeeded and stores its result (ARCHITECTURE §8).
    yield* io.publish({ type: "done", result });

    return result;
  });
