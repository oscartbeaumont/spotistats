import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testDatabase";
import { ingestPlays } from "../userStore/ingest";
import { counts } from "../userStore/query";
import { openStore, type TestStore } from "../userStore/testSql";
import {
  importLegacyAccount,
  legacyUserExists,
  listLegacyUserIds,
  readLegacyPage,
  readLegacyPlan,
  readLegacyUser,
  splitArtistNames,
  verifyMigration,
} from "./legacy";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

interface UserSeed {
  readonly displayName?: string | null;
  readonly enabled?: number;
  readonly createdAt?: number;
  readonly lastReadAt?: number;
}

const addUser = (id: string, seed: UserSeed = {}) => {
  test.database
    .prepare(
      `INSERT INTO spotify_tracking_users
         (spotify_user_id, display_name, email, enabled, consented_at,
          disabled_at, created_at, updated_at, last_read_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .run(
      id,
      seed.displayName === undefined ? `Listener ${id}` : seed.displayName,
      `${id}@example.test`,
      seed.enabled ?? 1,
      111,
      seed.createdAt ?? 1_000,
      seed.createdAt ?? 1_000,
      seed.lastReadAt ?? 2_000,
    );
};

const addToken = (id: string, refreshToken = "legacy-refresh") => {
  test.database
    .prepare(
      "INSERT INTO spotify_tokens (spotify_user_id, refresh_token, scope, updated_at) VALUES (?, ?, ?, ?)",
    )
    .run(id, refreshToken, "user-read-recently-played user-top-read", 1_500);
};

const addSync = (
  id: string,
  state: { cursorMs?: number | null; nextSyncAfter?: number; error?: string | null } = {},
) => {
  test.database
    .prepare(
      `INSERT INTO spotify_sync_state
         (spotify_user_id, last_played_at_ms, last_success_at, last_error, next_sync_after, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      state.cursorMs === undefined ? 900_000 : state.cursorMs,
      1_400,
      state.error ?? null,
      state.nextSyncAfter ?? 3_000,
      1_500,
    );
};

const addTrack = (
  id: string,
  track: {
    readonly name: string;
    readonly album?: string | null;
    readonly artists?: string | null;
    readonly durationMs?: number | null;
    readonly url?: string | null;
    readonly imageUrl?: string | null;
  },
) => {
  test.database
    .prepare(
      `INSERT INTO spotify_tracks
         (spotify_track_id, name, album_name, artist_names, duration_ms, uri,
          external_url, image_url, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      track.name,
      track.album === undefined ? "Album" : track.album,
      track.artists === undefined ? "Artist One" : track.artists,
      track.durationMs === undefined ? 180_000 : track.durationMs,
      `spotify:track:${id}`,
      track.url ?? `https://open.spotify.com/track/${id}`,
      track.imageUrl ?? null,
      // Deliberately empty: the migration must never read this column, and a
      // test that started to would produce the wrong artist list.
      '{"artists":[]}',
      1_600,
    );
};

const addListen = (input: {
  readonly id: string;
  readonly userId: string;
  readonly trackId: string;
  readonly playedAtMs: number;
}) => {
  test.database
    .prepare(
      `INSERT INTO spotify_listens
         (id, spotify_user_id, spotify_track_id, played_at, played_at_ms,
          context_type, context_uri, raw_json, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
    )
    .run(
      input.id,
      input.userId,
      input.trackId,
      new Date(input.playedAtMs).toISOString(),
      input.playedAtMs,
      1_700,
    );
};

const legacyUser = (id: string) =>
  test.run((sql) =>
    Effect.gen(function* () {
      const user = yield* readLegacyUser(sql, id);

      if (user === null) throw new Error("fixture user missing");

      return user;
    }),
  );

describe("splitArtistNames", () => {
  it("recovers the list the legacy join produced", () => {
    expect(splitArtistNames("Aurora Vale, Kite Theory")).toEqual([
      "Aurora Vale",
      "Kite Theory",
    ]);
    expect(splitArtistNames(" Single Artist ")).toEqual(["Single Artist"]);
  });

  it("trims empty segments and falls back when a track has no artists", () => {
    expect(splitArtistNames("A,, B,")).toEqual(["A", "B"]);
    expect(splitArtistNames(null)).toEqual(["Unknown artist"]);
    expect(splitArtistNames("  ")).toEqual(["Unknown artist"]);
  });
});

describe("reading the legacy tables", () => {
  it("lists every user in id order and answers existence", async () => {
    addUser("user-b");
    addUser("user-a");

    const [ids, present, missing] = await test.run((sql) =>
      Effect.all([
        listLegacyUserIds(sql),
        legacyUserExists(sql, "user-a"),
        legacyUserExists(sql, "nope"),
      ]),
    );

    expect(ids).toEqual(["user-a", "user-b"]);
    expect(present).toBe(true);
    expect(missing).toBe(false);
  });

  it("maps the token and sync rows onto one legacy user", async () => {
    addUser("user-a", { displayName: "Ada", lastReadAt: 4_000 });
    addToken("user-a", "token-abc");
    addSync("user-a", { cursorMs: 123_456, nextSyncAfter: 9_000, error: "old" });

    const user = await legacyUser("user-a");

    expect(user).toEqual({
      spotifyUserId: "user-a",
      displayName: "Ada",
      enabled: true,
      consentedAt: 111,
      createdAt: 1_000,
      lastReadAt: 4_000,
      refreshToken: "token-abc",
      scopes: "user-read-recently-played user-top-read",
      cursorMs: 123_456,
      lastSyncAt: 1_400,
      lastError: "old",
      nextSyncAfter: 9_000,
    });
  });

  it("reads nulls when a user has no token or sync row", async () => {
    addUser("user-a");

    const user = await legacyUser("user-a");

    expect(user.refreshToken).toBeNull();
    expect(user.scopes).toBeNull();
    expect(user.cursorMs).toBeNull();
    expect(user.lastSyncAt).toBeNull();
    expect(user.nextSyncAfter).toBeNull();
  });

  it("keyset-pages listens in (played_at_ms, id) order without gaps or repeats", async () => {
    addUser("user-a");

    for (const [index, trackId] of ["t1", "t2", "t3", "t4", "t5"].entries()) {
      addTrack(trackId, { name: `Track ${index}` });
    }

    // Two listens share a timestamp, so the id breaks the tie.
    addListen({ id: "l2", userId: "user-a", trackId: "t1", playedAtMs: 20_000 });
    addListen({ id: "l1", userId: "user-a", trackId: "t1", playedAtMs: 10_000 });
    addListen({ id: "l4", userId: "user-a", trackId: "t2", playedAtMs: 20_000 });
    addListen({ id: "l3", userId: "user-a", trackId: "t3", playedAtMs: 20_000 });
    addListen({ id: "l5", userId: "user-a", trackId: "t4", playedAtMs: 30_000 });
    // Another user's listen must never leak into this page stream.
    addUser("user-b");
    addListen({ id: "l6", userId: "user-b", trackId: "t5", playedAtMs: 25_000 });

    const ids: string[] = [];
    let cursor: { readonly playedAtMs: number; readonly id: string } | null =
      null;
    let pages = 0;

    for (;;) {
      const page = await test.run((sql) =>
        readLegacyPage(sql, "user-a", { after: cursor, limit: 2 }),
      );

      ids.push(...page.plays.map((play) => play.sourcePlayId));
      cursor = page.nextCursor;
      pages += 1;

      if (cursor === null) break;
    }

    expect(pages).toBe(3);
    expect(ids).toEqual(["l1", "l2", "l3", "l4", "l5"]);
  });

  it("maps a listen to a HistoryPlay without reading raw_json", async () => {
    addUser("user-a");
    addTrack("t1", {
      name: "Midnight City",
      album: null,
      artists: "M83, Kite Theory",
      durationMs: 243_000,
      url: "https://open.spotify.com/track/t1",
      imageUrl: "https://i.test/t1.jpg",
    });
    addListen({ id: "l1", userId: "user-a", trackId: "t1", playedAtMs: 50_000 });

    const page = await test.run((sql) =>
      readLegacyPage(sql, "user-a", { after: null, limit: 10 }),
    );

    expect(page.nextCursor).toBeNull();
    expect(page.plays).toEqual([
      {
        track: {
          service: "spotify",
          id: "t1",
          title: "Midnight City",
          artists: ["M83", "Kite Theory"],
          album: null,
          durationMs: 243_000,
          imageUrl: "https://i.test/t1.jpg",
          url: "https://open.spotify.com/track/t1",
        },
        playedAtMs: 50_000,
        precision: "exact",
        sourcePlayId: "l1",
      },
    ]);
  });

  it("counts the rows and the listening time the verify step compares", async () => {
    addUser("user-a");
    addTrack("t1", { name: "One", durationMs: 120_000 });
    addTrack("t2", { name: "Two", durationMs: null });
    addListen({ id: "l1", userId: "user-a", trackId: "t1", playedAtMs: 1 });
    addListen({ id: "l2", userId: "user-a", trackId: "t1", playedAtMs: 2 });
    addListen({ id: "l3", userId: "user-a", trackId: "t2", playedAtMs: 3 });

    const plan = await test.run((sql) => readLegacyPlan(sql, "user-a"));

    expect(plan).toEqual({ listens: 3, listeningMs: 240_000 });
  });
});

describe("importLegacyAccount", () => {
  it("creates the account, private profile and Spotify identity once", async () => {
    addUser("user-a", {
      displayName: "Ada",
      createdAt: 1_234,
      lastReadAt: 5_678,
    });
    addToken("user-a", "token-abc");
    addSync("user-a", { cursorMs: 900_000, nextSyncAfter: 9_000 });

    const user = await legacyUser("user-a");

    const first = await test.run((sql) =>
      importLegacyAccount(sql, user, "v1.sealed", 10_000),
    );
    const second = await test.run((sql) =>
      importLegacyAccount(sql, user, "v1.sealed", 11_000),
    );

    expect(first.created).toBe(true);
    expect(second).toEqual({ accountId: first.accountId, created: false });

    const account = test.database
      .prepare(
        "SELECT display_name AS displayName, timezone, created_at AS createdAt, last_seen_at AS lastSeenAt FROM accounts",
      )
      .get() as { displayName: string; timezone: string; createdAt: number; lastSeenAt: number };

    expect(account).toEqual({
      displayName: "Ada",
      timezone: "UTC",
      createdAt: 1_234,
      lastSeenAt: 5_678,
    });

    const profile = test.database
      .prepare(
        "SELECT is_public AS isPublic, show_totals AS showTotals, show_top_artists AS showTopArtists, show_top_tracks AS showTopTracks, show_avatar AS showAvatar, period FROM profiles",
      )
      .get() as {
      isPublic: number;
      showTotals: number;
      showTopArtists: number;
      showTopTracks: number;
      showAvatar: number;
      period: string;
    };

    expect(profile).toEqual({
      isPublic: 0,
      showTotals: 1,
      showTopArtists: 1,
      showTopTracks: 1,
      showAvatar: 0,
      period: "30d",
    });

    const identity = test.database
      .prepare(
        `SELECT account_id AS accountId, service, external_user_id AS externalUserId,
                email, scopes, refresh_token_enc AS refreshTokenEnc, status,
                history_sync AS historySync, history_consented_at AS consentedAt,
                sync_cursor AS syncCursor, next_sync_after AS nextSyncAfter,
                last_sync_at AS lastSyncAt
         FROM identities`,
      )
      .get() as {
      accountId: string;
      service: string;
      externalUserId: string;
      email: string | null;
      scopes: string;
      refreshTokenEnc: string | null;
      status: string;
      historySync: string;
      consentedAt: number | null;
      syncCursor: string | null;
      nextSyncAfter: number;
      lastSyncAt: number | null;
    };

    expect(identity).toEqual({
      accountId: first.accountId,
      service: "spotify",
      externalUserId: "user-a",
      // The migration does not move personal data the app can refetch.
      email: null,
      scopes: "user-read-recently-played user-top-read",
      refreshTokenEnc: "v1.sealed",
      status: "active",
      historySync: "on",
      consentedAt: 111,
      syncCursor: "900000",
      nextSyncAfter: 9_000,
      lastSyncAt: 1_400,
    });
  });

  it("reuses an identity a previous run or a sign-in already linked", async () => {
    addUser("user-a");
    addToken("user-a");

    test.database
      .prepare(
        `INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at)
         VALUES ('existing-account', 'Existing', 'UTC', 1, 1, 1)`,
      )
      .run();
    test.database
      .prepare(
        `INSERT INTO identities
           (id, account_id, service, external_user_id, scopes, status, history_sync,
            next_sync_after, created_at, updated_at)
         VALUES ('existing-identity', 'existing-account', 'spotify', 'user-a', 'fresh-scope',
                 'active', 'on', 0, 1, 1)`,
      )
      .run();

    const user = await legacyUser("user-a");
    const result = await test.run((sql) =>
      importLegacyAccount(sql, user, "v1.sealed", 2_000),
    );

    expect(result).toEqual({ accountId: "existing-account", created: false });

    const accounts = test.database.prepare("SELECT COUNT(*) AS count FROM accounts").get() as {
      count: number;
    };
    const identity = test.database
      .prepare("SELECT scopes FROM identities WHERE id = 'existing-identity'")
      .get() as { scopes: string };

    expect(accounts.count).toBe(1);
    expect(identity.scopes).toBe("fresh-scope");
  });

  it("keeps a disabled user's history while turning sync off", async () => {
    addUser("user-b", { enabled: 0, lastReadAt: 0 });
    addToken("user-b");

    const user = await legacyUser("user-b");
    const result = await test.run((sql) =>
      importLegacyAccount(sql, user, "v1.sealed", 2_000),
    );

    const identity = test.database
      .prepare(
        "SELECT history_sync AS historySync, status FROM identities WHERE account_id = ?",
      )
      .get(result.accountId) as { historySync: string; status: string };
    const account = test.database
      .prepare("SELECT last_seen_at AS lastSeenAt FROM accounts WHERE id = ?")
      .get(result.accountId) as { lastSeenAt: number };

    expect(identity).toEqual({ historySync: "off", status: "active" });
    // No legacy visit time means the migration itself is the last sighting.
    expect(account.lastSeenAt).toBe(2_000);
  });

  it("marks an account with no legacy token for reauthorisation and no sync", async () => {
    addUser("user-c");

    const user = await legacyUser("user-c");
    const result = await test.run((sql) =>
      importLegacyAccount(sql, user, null, 2_000),
    );

    const identity = test.database
      .prepare(
        "SELECT history_sync AS historySync, status, refresh_token_enc AS refreshTokenEnc FROM identities WHERE account_id = ?",
      )
      .get(result.accountId) as {
      historySync: string;
      status: string;
      refreshTokenEnc: string | null;
    };

    expect(identity).toEqual({
      historySync: "off",
      status: "reauth_required",
      refreshTokenEnc: null,
    });
  });
});

describe("the migrated store", () => {
  let store: TestStore;

  beforeEach(() => {
    store = openStore();
  });

  afterEach(() => store.close());

  it("matches the legacy counts, and re-running writes nothing new", async () => {
    addUser("user-a");
    addTrack("t1", { name: "One", artists: "A", durationMs: 120_000 });
    addTrack("t2", { name: "Two", artists: "A, B", durationMs: 200_000 });
    addTrack("t3", { name: "Three", artists: null, durationMs: 90_000 });

    // Real epoch milliseconds: the store normalises Spotify's end time to a
    // start time, and the "all" stats window starts at zero.
    const base = Date.UTC(2024, 0, 1, 12);

    addListen({ id: "l1", userId: "user-a", trackId: "t1", playedAtMs: base });
    addListen({ id: "l2", userId: "user-a", trackId: "t1", playedAtMs: base + 300_000 });
    addListen({ id: "l3", userId: "user-a", trackId: "t2", playedAtMs: base + 600_000 });
    addListen({ id: "l4", userId: "user-a", trackId: "t3", playedAtMs: base + 900_000 });

    const plan = await test.run((sql) => readLegacyPlan(sql, "user-a"));
    const page = await test.run((sql) =>
      readLegacyPage(sql, "user-a", { after: null, limit: 50 }),
    );

    const ingest = () =>
      ingestPlays(store.sql, { source: "spotify", plays: page.plays });

    const first = ingest();
    const second = ingest();

    expect(first).toEqual({ inserted: 4, duplicates: 0, skipped: 0 });
    expect(second).toEqual({ inserted: 0, duplicates: 0, skipped: 4 });

    const storeCounts = counts(store.sql);
    const spotifyPlays =
      storeCounts.bySource.find((source) => source.source === "spotify")?.plays ??
      0;

    expect(
      verifyMigration({
        plan,
        migratedPlays: spotifyPlays,
        migratedListeningMs: storeCounts.listeningMs,
      }),
    ).toMatchObject({
      legacyListens: 4,
      migratedPlays: 4,
      legacyListeningMs: 530_000,
      migratedListeningMs: 530_000,
      countsMatch: true,
      listeningMsMatch: true,
      passed: true,
    });

    // The store rows carry the legacy id, so a later run is a skip.
    const bySource = storeCounts.bySource;
    expect(bySource).toEqual([
      { source: "spotify", plays: 4, listeningMs: 530_000 },
    ]);
    expect(storeCounts.plays).toBe(4);
  });
});

describe("verifyMigration", () => {
  const plan = { listens: 1_000, listeningMs: 200_000 };

  it("passes an exact copy", () => {
    expect(
      verifyMigration({
        plan,
        migratedPlays: 1_000,
        migratedListeningMs: 200_000,
      }).passed,
    ).toBe(true);
  });

  it("fails a count mismatch even when the time matches", () => {
    const result = verifyMigration({
      plan,
      migratedPlays: 999,
      migratedListeningMs: 200_000,
    });

    expect(result.countsMatch).toBe(false);
    expect(result.passed).toBe(false);
  });

  it("allows MIGRATION.md's 0.1% listening-time drift", () => {
    const within = verifyMigration({
      plan,
      migratedPlays: 1_000,
      migratedListeningMs: 200_150,
    });
    const outside = verifyMigration({
      plan,
      migratedPlays: 1_000,
      migratedListeningMs: 201_000,
    });

    expect(within.listeningMsMatch).toBe(true);
    expect(outside.listeningMsMatch).toBe(false);
    expect(outside.passed).toBe(false);
  });
});
