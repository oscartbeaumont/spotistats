import { D1Client } from "@effect/sql-d1";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { UpstreamError } from "~/api";
import { redirectHoldMs } from "~/lib/usernames";

import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Jobs as JobsRepo } from "../db/jobs";
import { Profiles } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { Usernames } from "../db/usernames";
import { SqliteD1 } from "../sqliteD1";
import { deleteAllHistory, deleteSource } from "../userStore/delete";
import { ingestPlays } from "../userStore/ingest";
import {
  counts,
  exportPlays,
  type ExportOptions,
} from "../userStore/query";
import { openStore, type TestStore } from "../userStore/testSql";
import { UserStores, type UserStoresShape } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import type { HistoryPlay } from "../services/model";
import { makeMergeIo } from "./operations";
import type { MergePage } from "./plan";

/**
 * The merge's data moves, against the real repositories and real UserStore
 * SQLite. Only the Durable Object transport is faked: each account is an
 * in-memory store, so the copy runs the same export and ingest code the Worker
 * runs.
 */

const survivor = "account-a";
const merged = "account-b";

const start = Date.UTC(2026, 0, 1, 12, 0, 0);

const spotifyPlay: HistoryPlay = {
  track: {
    service: "spotify",
    id: "sp-1",
    title: "Midnight City",
    artists: ["M83"],
    durationMs: 180_000,
  },
  playedAtMs: start + 180_000,
  precision: "exact",
  sourcePlayId: "sp-play-1",
};

const lastfmPlay: HistoryPlay = {
  track: {
    service: "lastfm",
    id: "lf-1",
    title: "Midnight City",
    artists: ["M83"],
  },
  playedAtMs: start + 30_000,
  precision: "exact",
  sourcePlayId: "lf-play-1",
};

let test: TestDatabase;
let survivorStore: TestStore;
let mergedStore: TestStore;

const stub = (store: TestStore): DurableObjectStub<UserStore> =>
  // oxlint-disable-next-line quality/no-chained-type-assertions -- a platform stub carries a brand the double cannot provide
  ({
    counts: async () => counts(store.sql),
    exportPlays: async (
      cursor: number | null,
      limit: number,
      options?: ExportOptions,
    ) => exportPlays(store.sql, cursor, limit, options),
    ingest: async (batch: Parameters<typeof ingestPlays>[1]) =>
      ingestPlays(store.sql, batch),
    deleteAll: async () => {
      deleteAllHistory(store.sql);
    },
  }) as unknown as DurableObjectStub<UserStore>;

const stores: UserStoresShape = {
  forAccount: (accountId: string) =>
    stub(accountId === survivor ? survivorStore : mergedStore),
};

const build = async (
  options: { readonly failSetUsernameOnce?: boolean } = {},
) => {
  const database = Layer.orDie(
    D1Client.layer({ db: new SqliteD1(test.database) }),
  );

  /**
   * The real repository, with one failing profile write when asked. That is
   * the retry the merge's username step has to survive: the name moves first
   * and the profile write is the one that fails.
   */
  const profiles = options.failSetUsernameOnce
    ? Layer.effect(
        Profiles,
        Effect.gen(function* () {
          const repository = yield* Profiles.make;
          let failures = 1;

          return {
            ...repository,
            setUsername: (
              accountId: string,
              username: string | null,
              now: number,
            ) => {
              if (failures > 0) {
                failures -= 1;

                return Effect.fail(
                  new UpstreamError({
                    service: "database",
                    message: "transient profile failure",
                    status: null,
                  }),
                );
              }

              return repository.setUsername(accountId, username, now);
            },
          };
        }),
      )
    : Profiles.layer;

  const repositories = Layer.mergeAll(
    Accounts.layer,
    Identities.layer,
    JobsRepo.layer,
    profiles,
    Sessions.layer,
    Usernames.layer,
  ).pipe(Layer.provide(database));

  return Effect.runPromise(
    makeMergeIo({
      survivorAccountId: survivor,
      mergedAccountId: merged,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(repositories, Layer.succeed(UserStores, stores)),
      ),
    ),
  );
};

const row = <A>(query: string, ...params: (string | number)[]): A | undefined =>
  test.database.prepare(query).get(...params) as A | undefined;

const account = (id: string, name: string) => {
  const now = Date.now();

  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, ?, 'UTC', ?, ?, ?)",
    )
    .run(id, name, now, now, now);
};

const profile = (accountId: string, username: string | null) => {
  test.database
    .prepare(
      "INSERT INTO profiles (account_id, username, updated_at) VALUES (?, ?, ?)",
    )
    .run(accountId, username, Date.now());
};

const username = (
  name: string,
  accountId: string,
  status = "active",
  holdUntil: number | null = null,
) => {
  test.database
    .prepare(
      "INSERT INTO usernames (name, account_id, status, hold_until, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(name, accountId, status, holdUntil, Date.now());
};

/** Copies every page the way the workflow's plan loop does. */
const copyAll = async (
  io: Awaited<ReturnType<typeof build>>,
): Promise<readonly MergePage[]> => {
  const pages: MergePage[] = [];
  let cursor: number | null = null;

  do {
    const page: MergePage = await Effect.runPromise(io.copyPage(cursor));

    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);

  return pages;
};

beforeEach(() => {
  test = createTestDatabase();
  survivorStore = openStore();
  mergedStore = openStore();

  account(survivor, "Oscar");
  account(merged, "Oscar's old account");
});

afterEach(() => {
  survivorStore.close();
  mergedStore.close();
  test.close();
});

describe("account merge operations", () => {
  it("copies B's history into A with the original sources and dedupe", async () => {
    ingestPlays(mergedStore.sql, { source: "spotify", plays: [spotifyPlay] });
    // A already has the same listen from Last.fm: the copy must dedupe
    // against it instead of counting the play twice (ARCHITECTURE §4).
    ingestPlays(survivorStore.sql, { source: "lastfm", plays: [lastfmPlay] });

    const io = await build();

    expect(await Effect.runPromise(io.countPlays)).toBe(1);

    const pages = await copyAll(io);

    expect(pages.at(-1)).toMatchObject({
      nextCursor: null,
      inserted: 0,
      duplicates: 1,
      skipped: 0,
    });

    const after = counts(survivorStore.sql);

    expect(after.canonicalPlays).toBe(1);
    expect(after.plays).toBe(2);
    expect(after.bySource.map((source) => source.source).sort()).toEqual([
      "lastfm",
      "spotify",
    ]);
  });


  it("copies Spotify rows at their stored start time and still dedupes", async () => {
    // B stores the start of the play (start), even though Spotify reported its
    // end. The copy must keep it exactly and still recognise A's Last.fm
    // report of the same listen.
    ingestPlays(mergedStore.sql, { source: "spotify", plays: [spotifyPlay] });
    ingestPlays(survivorStore.sql, { source: "lastfm", plays: [lastfmPlay] });

    const io = await build();

    await copyAll(io);

    const copied = survivorStore.database
      .prepare(
        "SELECT played_at_ms AS playedAtMs, duplicate_of AS duplicateOf FROM plays WHERE source = 'spotify'",
      )
      .get() as { playedAtMs: number; duplicateOf: number | null } | undefined;

    expect(copied?.playedAtMs).toBe(start);
    expect(copied?.duplicateOf).not.toBeNull();
  });

  it("copies extended-history rows without subtracting ms_played again", async () => {
    const extendedPlay: HistoryPlay = {
      track: {
        service: "spotify",
        id: "sp-ext-1",
        title: "Midnight City",
        artists: ["M83"],
        durationMs: 200_000,
      },
      playedAtMs: start + 200_000,
      msPlayed: 200_000,
      precision: "exact",
      sourcePlayId: "history-1",
    };

    ingestPlays(mergedStore.sql, {
      source: "file:spotify-extended",
      plays: [extendedPlay],
    });

    const io = await build();

    await copyAll(io);

    const copied = survivorStore.database
      .prepare(
        "SELECT played_at_ms AS playedAtMs FROM plays WHERE source = 'file:spotify-extended'",
      )
      .get() as { playedAtMs: number } | undefined;

    expect(copied?.playedAtMs).toBe(start);
  });
  it("copies B's duplicate rows so deleting a source in A re-promotes the other", async () => {
    ingestPlays(mergedStore.sql, { source: "spotify", plays: [spotifyPlay] });
    // B holds its own Last.fm duplicate of the Spotify play: the copy must
    // bring both rows, or deleting Spotify in A would erase the listen.
    expect(
      ingestPlays(mergedStore.sql, { source: "lastfm", plays: [lastfmPlay] }),
    ).toEqual({ inserted: 0, duplicates: 1, skipped: 0 });

    const io = await build();

    expect(await Effect.runPromise(io.countPlays)).toBe(2);

    const pages = await copyAll(io);

    expect(pages.at(-1)).toMatchObject({
      nextCursor: null,
      inserted: 1,
      duplicates: 1,
      skipped: 0,
    });

    const copied = counts(survivorStore.sql);

    expect(copied.canonicalPlays).toBe(1);
    expect(copied.plays).toBe(2);

    // Deleting the Spotify history leaves the Last.fm listen counting, just
    // as it would have in B (ARCHITECTURE §4).
    expect(deleteSource(survivorStore.sql, "spotify")).toEqual({ deleted: 1 });

    const remaining = counts(survivorStore.sql);

    expect(remaining.canonicalPlays).toBe(1);
    expect(remaining.bySource).toEqual([
      { source: "lastfm", plays: 1, listeningMs: 180_000 },
    ]);
  });

  it("keeps copied plays when the merged account's history is deleted", async () => {
    ingestPlays(mergedStore.sql, { source: "spotify", plays: [spotifyPlay] });

    const io = await build();

    await copyAll(io);
    await Effect.runPromise(io.deleteHistory);

    expect(counts(survivorStore.sql).canonicalPlays).toBe(1);
    expect(counts(mergedStore.sql).plays).toBe(0);
  });

  it("moves connections and jobs, ends sessions and deletes B", async () => {
    const now = Date.now();

    test.database
      .prepare(
        "INSERT INTO identities (id, account_id, service, external_user_id, status, history_sync, next_sync_after, created_at, updated_at) VALUES ('id-b', ?, 'spotify', 'sp-user', 'active', 'on', 0, ?, ?)",
      )
      .run(merged, now, now);
    test.database
      .prepare(
        "INSERT INTO jobs (id, account_id, kind, status, params_json, created_at, updated_at) VALUES ('job-b', ?, 'backup', 'succeeded', '{}', ?, ?)",
      )
      .run(merged, now, now);
    test.database
      .prepare(
        "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at) VALUES ('session-b', ?, ?, ?, ?)",
      )
      .run(merged, now, now + 86_400_000, now);
    profile(merged, null);

    const io = await build();

    await Effect.runPromise(io.verify);
    expect(await Effect.runPromise(io.moveIdentities)).toBe(1);
    expect(await Effect.runPromise(io.moveJobs)).toBe(1);
    expect(await Effect.runPromise(io.deleteSessions)).toBe(1);
    await Effect.runPromise(io.deleteProfile);
    await Effect.runPromise(io.deleteHistory);
    expect(await Effect.runPromise(io.deleteAccount)).toBe(true);

    expect(row<{ accountId: string }>(
      "SELECT account_id AS accountId FROM identities WHERE id = 'id-b'",
    )).toEqual({ accountId: survivor });
    expect(row<{ accountId: string }>(
      "SELECT account_id AS accountId FROM jobs WHERE id = 'job-b'",
    )).toEqual({ accountId: survivor });
    expect(
      row<{ count: number }>(
        "SELECT COUNT(*) AS count FROM sessions WHERE account_id = ?",
        merged,
      ),
    ).toEqual({ count: 0 });
    expect(
      row<{ count: number }>(
        "SELECT COUNT(*) AS count FROM profiles WHERE account_id = ?",
        merged,
      ),
    ).toEqual({ count: 0 });
    expect(
      row<{ count: number }>(
        "SELECT COUNT(*) AS count FROM accounts WHERE id = ?",
        merged,
      ),
    ).toEqual({ count: 0 });
  });

  it("hands B's username to A when A has none", async () => {
    profile(survivor, null);
    profile(merged, "old-name");
    username("old-name", merged);

    const io = await build();

    expect(await Effect.runPromise(io.settleUsername)).toBe("moved");

    expect(
      row<{ accountId: string; status: string }>(
        "SELECT account_id AS accountId, status FROM usernames WHERE name = 'old-name'",
      ),
    ).toEqual({ accountId: survivor, status: "active" });
    expect(
      row<{ username: string | null }>(
        "SELECT username FROM profiles WHERE account_id = ?",
        survivor,
      ),
    ).toEqual({ username: "old-name" });
  });

  it("repairs A's profile when the profile write failed after the name moved", async () => {
    profile(survivor, null);
    profile(merged, "old-name");
    username("old-name", merged);

    // The first attempt moves the name, then fails to record it on A.
    const failed = await build({ failSetUsernameOnce: true });
    const outcome = await Effect.runPromise(Effect.result(failed.settleUsername));

    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "MergeFailure" },
    });
    expect(
      row<{ accountId: string }>(
        "SELECT account_id AS accountId FROM usernames WHERE name = 'old-name'",
      ),
    ).toEqual({ accountId: survivor });
    expect(
      row<{ username: string | null }>(
        "SELECT username FROM profiles WHERE account_id = ?",
        survivor,
      ),
    ).toEqual({ username: null });

    // The workflow retries the step: A's profile converges on the name row.
    const io = await build();

    expect(await Effect.runPromise(io.settleUsername)).toBe("moved");
    expect(
      row<{ username: string | null }>(
        "SELECT username FROM profiles WHERE account_id = ?",
        survivor,
      ),
    ).toEqual({ username: "old-name" });
  });

  it("holds B's username for 30 days when A already has one", async () => {
    profile(survivor, "my-name");
    username("my-name", survivor);
    profile(merged, "old-name");
    username("old-name", merged);

    const before = Date.now();
    const io = await build();

    expect(await Effect.runPromise(io.settleUsername)).toBe("held");

    const held = row<{ accountId: string | null; status: string; holdUntil: number }>(
      "SELECT account_id AS accountId, status, hold_until AS holdUntil FROM usernames WHERE name = 'old-name'",
    );

    expect(held?.accountId).toBeNull();
    expect(held?.status).toBe("held");
    expect(held?.holdUntil).toBeGreaterThanOrEqual(before + redirectHoldMs);
    expect(
      row<{ username: string | null }>(
        "SELECT username FROM profiles WHERE account_id = ?",
        survivor,
      ),
    ).toEqual({ username: "my-name" });
  });

  it("refuses to verify an account that no longer exists", async () => {
    test.database.prepare("DELETE FROM accounts WHERE id = ?").run(merged);

    const io = await build();
    const outcome = await Effect.runPromise(Effect.result(io.verify));

    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "MergeFailure" },
    });
  });

  it("refuses to merge an account into itself", async () => {
    const database = Layer.orDie(
      D1Client.layer({ db: new SqliteD1(test.database) }),
    );
    const repositories = Layer.mergeAll(
      Accounts.layer,
      Identities.layer,
      JobsRepo.layer,
      Profiles.layer,
      Sessions.layer,
      Usernames.layer,
    ).pipe(Layer.provide(database));

    const io = await Effect.runPromise(
      makeMergeIo({
        survivorAccountId: survivor,
        mergedAccountId: survivor,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(repositories, Layer.succeed(UserStores, stores)),
        ),
      ),
    );

    const outcome = await Effect.runPromise(Effect.result(io.verify));

    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "MergeFailure" },
    });
  });
});
