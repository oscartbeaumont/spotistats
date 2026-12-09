import { Effect } from "effect";

import { redirectHoldMs } from "~/lib/usernames";

import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Jobs as JobsRepo } from "../db/jobs";
import { Profiles } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { Usernames } from "../db/usernames";
import type { HistoryPlay, PlaySource } from "../services/model";
import { UserStores } from "../userStore/client";
import type { ExportedPlay } from "../userStore/query";
import { MergeFailure, type MergeIo } from "./plan";

/**
 * The repositories behind one account merge (T22).
 *
 * The workflow and the tests both build this: the workflow supplies the real
 * Durable Objects and D1, the tests supply a test database and in-memory
 * stores. Keeping the SQL and RPC here, rather than in the workflow class,
 * means the merge rules can be exercised without the Workflows platform.
 */

export interface MergeAccountIds {
  /** The signed-in account, which survives. */
  readonly survivorAccountId: string;
  /** The account merged in and deleted. */
  readonly mergedAccountId: string;
}

/**
 * Everything but progress publishing: only the workflow owns a JobHub, and a
 * hub that cannot be reached must not be part of the data move.
 */
export type MergeOperations = Omit<MergeIo, "publish">;

/**
 * How many plays one copy step moves.
 *
 * Small enough that one Durable Object call and one Workflow step result stay
 * modest; large enough that a 70k-play account is tens of steps, not hundreds.
 */
export const mergePageSize = 1_000;

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const databaseFailure =
  (action: string) =>
  (error: { readonly message: string }): MergeFailure =>
    new MergeFailure({ message: `${action}: ${error.message}` });

const storeFailure =
  (action: string) =>
  (cause: unknown): MergeFailure =>
    new MergeFailure({ message: `${action}: ${describe(cause)}` });

/** A page mixes sources; ingest takes one source per batch. */
const groupBySource = (
  rows: readonly ExportedPlay[],
): ReadonlyMap<PlaySource, readonly HistoryPlay[]> => {
  const groups = new Map<PlaySource, HistoryPlay[]>();

  for (const row of rows) {
    const play: HistoryPlay = {
      track: {
        service: row.track.service,
        id: row.track.id,
        isrc: row.track.isrc,
        title: row.track.title,
        artists: [...row.track.artists],
        album: row.track.album,
        durationMs: row.track.durationMs,
        imageUrl: row.track.imageUrl,
        url: row.track.url,
      },
      playedAtMs: row.playedAtMs,
      msPlayed: row.msPlayed,
      precision: row.precision,
      sourcePlayId: row.sourcePlayId,
    };

    const existing = groups.get(row.source);

    if (existing === undefined) {
      groups.set(row.source, [play]);
    } else {
      existing.push(play);
    }
  }

  return groups;
};

/**
 * Binds the merge steps to one pair of accounts.
 *
 * Every operation is idempotent: a retried step moves rows that have already
 * moved nowhere, deletes rows that are already gone without failing, and
 * re-ingests plays that the store already has as `skipped`.
 */
export const makeMergeIo = (
  ids: MergeAccountIds,
): Effect.Effect<
  MergeOperations,
  never,
  | Accounts
  | Identities
  | JobsRepo
  | Profiles
  | Sessions
  | Usernames
  | UserStores
> =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const identities = yield* Identities;
    const jobs = yield* JobsRepo;
    const profiles = yield* Profiles;
    const sessions = yield* Sessions;
    const usernames = yield* Usernames;
    const stores = yield* UserStores;

    const survivorStore = stores.forAccount(ids.survivorAccountId);
    const mergedStore = stores.forAccount(ids.mergedAccountId);

    const verifyAccount = Effect.gen(function* () {
      const survivor = yield* accounts
        .byId(ids.survivorAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not read the surviving account"),
          ),
        );

      if (survivor === null) {
        return yield* new MergeFailure({
          message: "The account you are signed in as no longer exists.",
        });
      }

      const merged = yield* accounts
        .byId(ids.mergedAccountId)
        .pipe(
          Effect.mapError(databaseFailure("Could not read the merged account")),
        );

      if (merged === null) {
        return yield* new MergeFailure({
          message: "The account being merged no longer exists.",
        });
      }

      if (merged.id === survivor.id) {
        return yield* new MergeFailure({
          message: "An account cannot be merged into itself.",
        });
      }
    });

    // Every row is copied, duplicates included, so the total is `plays` and
    // not `canonicalPlays`.
    const countPlays = Effect.tryPromise({
      try: async () => (await mergedStore.counts()).plays,
      catch: storeFailure("Could not count the merged history"),
    });

    const copyPage = (cursor: number | null) =>
      Effect.gen(function* () {
        const page = yield* Effect.tryPromise({
          try: () =>
            mergedStore.exportPlays(cursor, mergePageSize, {
              // Copy the rows another play shadows too: after the merge,
              // deleting one source in A must re-promote the other
              // (ARCHITECTURE §4), which is impossible if only the canonical
              // row travelled.
              includeDuplicates: true,
            }),
          catch: storeFailure("Could not read the merged history"),
        });

        let inserted = 0;
        let duplicates = 0;
        let skipped = 0;

        for (const [source, plays] of groupBySource(page.rows)) {
          const written = yield* Effect.tryPromise({
            // Export returns the stored start-of-play times, so the copy must
            // not run the source's end-to-start shift a second time: Spotify
            // rows would lose their duration and land minutes early.
            try: () => survivorStore.ingest({ source, plays, timestamps: "start" }),
            catch: storeFailure("Could not copy the history"),
          });

          inserted += written.inserted;
          duplicates += written.duplicates;
          skipped += written.skipped;
        }

        return { nextCursor: page.nextCursor, inserted, duplicates, skipped };
      });

    /**
     * A's profile and name win. When A has neither, B's name moves across
     * instead of being held: the survivor ends up with the most identity it
     * can, and the name is never free for a stranger in between.
     *
     * The step can run more than once after a failure, so it converges on the
     * name table rather than assuming a clean start: transferring a name and
     * recording it on A's profile are two writes, and a retry after the second
     * one failed must repair the pair instead of reporting "none".
     */
    const settleName = Effect.gen(function* () {
      const at = Date.now();

      yield* profiles
        .ensure(ids.survivorAccountId, at)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not read the surviving account's profile"),
          ),
        );

      const survivorProfile = yield* profiles
        .byAccount(ids.survivorAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not read the surviving account's profile"),
          ),
        );
      const survivorName = yield* usernames
        .byAccount(ids.survivorAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not read the surviving account's username"),
          ),
        );

      /** Names are authoritative; a profile that disagrees is repaired. */
      const repairProfile = Effect.gen(function* () {
        if (
          survivorName === null ||
          survivorProfile?.username === survivorName.name
        ) {
          return false;
        }

        yield* profiles
          .setUsername(ids.survivorAccountId, survivorName.name, at)
          .pipe(
            Effect.mapError(
              databaseFailure(
                "Could not record the surviving account's username",
              ),
            ),
          );

        return true;
      });

      const mergedName = yield* usernames
        .byAccount(ids.mergedAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not read the merged account's username"),
          ),
        );

      if (mergedName === null) {
        const repaired = yield* repairProfile;

        return repaired ? ("moved" as const) : ("none" as const);
      }

      if (survivorName === null && survivorProfile?.username === null) {
        const moved = yield* usernames
          .transfer(mergedName.name, ids.mergedAccountId, ids.survivorAccountId)
          .pipe(
            Effect.mapError(
              databaseFailure("Could not move the merged account's username"),
            ),
          );

        if (moved !== null) {
          yield* profiles
            .setUsername(ids.survivorAccountId, moved.name, at)
            .pipe(
              Effect.mapError(
                databaseFailure(
                  "Could not record the surviving account's username",
                ),
              ),
            );

          return "moved" as const;
        }
      }

      // A already has a name (or gained one since the check): B's name is held
      // for 30 days, exactly as an account deletion would (ARCHITECTURE §11).
      // Repair A's profile first: it may be stale from an earlier attempt.
      yield* repairProfile;

      yield* usernames
        .release(mergedName.name, at + redirectHoldMs)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not hold the merged account's username"),
          ),
        );

      return "held" as const;
    });

    return {
      verify: verifyAccount,
      countPlays,
      copyPage,
      moveIdentities: identities
        .moveToAccount(ids.mergedAccountId, ids.survivorAccountId, Date.now())
        .pipe(
          Effect.mapError(
            databaseFailure("Could not move the merged account's connections"),
          ),
        ),
      moveJobs: jobs
        .moveToAccount(ids.mergedAccountId, ids.survivorAccountId, Date.now())
        .pipe(
          Effect.mapError(
            databaseFailure("Could not move the merged account's jobs"),
          ),
        ),
      deleteSessions: sessions
        .removeByAccount(ids.mergedAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not end the merged account's sessions"),
          ),
        ),
      settleUsername: settleName,
      deleteProfile: profiles
        .remove(ids.mergedAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not delete the merged account's profile"),
          ),
        ),
      deleteHistory: Effect.tryPromise({
        try: () => mergedStore.deleteAll(),
        catch: storeFailure("Could not delete the merged history"),
      }),
      deleteAccount: accounts
        .remove(ids.mergedAccountId)
        .pipe(
          Effect.mapError(
            databaseFailure("Could not delete the merged account"),
          ),
        ),
    };
  });
