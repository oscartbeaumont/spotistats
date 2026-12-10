import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PublicSummary, PublicSummaryPeriod, UpstreamError } from "~/api";
import { redirectHoldMs, renameCooldownMs } from "~/lib/usernames";

import { Accounts } from "./db/accounts";
import { Profiles } from "./db/profiles";
import { Usernames } from "./db/usernames";
import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import {
  parsePublicProfilePath,
  parseSummaryVersion,
  ProfileService,
  publicProfileCacheControl,
  publicProfileCacheHeader,
  publicProfileMissCacheControl,
  publicProfilePage,
  publicProfilePath,
  publicProfileResponse,
  type ProfileServiceShape,
} from "./profiles";
import { UserStores } from "./userStore/client";
import type { UserStore } from "./userStore/UserStore";

const summary: PublicSummary = {
  period: "30d",
  listens: 1_200,
  listeningMs: 3_600_000,
  artists: 40,
  streak: { current: 3, longest: 9 },
  topArtists: [
    {
      name: "M83",
      listens: 120,
      imageUrl: "https://i.scdn.co/image/artist.jpg",
    },
  ],
  topTracks: [
    {
      name: "Midnight City",
      artistNames: "M83",
      imageUrl: "https://i.scdn.co/image/track.jpg",
    },
  ],
};

let test: TestDatabase;
let clock: number;
let requestedPeriod: PublicSummaryPeriod | null;
let requestedPeriods: PublicSummaryPeriod[];
let storeSummary: PublicSummary;
let storeSummaryByPeriod: Partial<Record<PublicSummaryPeriod, PublicSummary>>;
let storeFailure: Error | null;

const summaryStore = {
  publicSummary: (period: PublicSummaryPeriod) => {
    requestedPeriod = period;
    requestedPeriods.push(period);

    if (storeFailure !== null) throw storeFailure;

    return storeSummaryByPeriod[period] ?? { ...storeSummary, period };
  },
};

const userStores = Layer.succeed(UserStores, {
  // A Durable Object stub carries a platform brand the double cannot provide;
  // the service only calls `publicSummary` on it.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
  forAccount: () => summaryStore as unknown as DurableObjectStub<UserStore>,
});

/**
 * The whole service, with the database layers kept together so a test provides
 * once. `clock` is read when a call runs, not when the layer is built.
 */
const TestLive = ProfileService.layerWithClock(() => clock).pipe(
  Layer.provideMerge(Accounts.layer),
  Layer.provideMerge(Layer.mergeAll(Profiles.layer, Usernames.layer)),
  Layer.provideMerge(userStores),
);

beforeEach(() => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, avatar_url, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'https://example.test/me.png', 'UTC', 0, 0, 0), ('account-2', 'Someone', NULL, 'UTC', 0, 0, 0)",
    )
    .run();
  // The public avatar comes from the selected connection, so every profile
  // avatar test has one identity with a picture per service.
  test.database
    .prepare(
      "INSERT INTO identities (id, account_id, service, external_user_id, avatar_url, created_at, updated_at) VALUES ('identity-spotify', 'account-1', 'spotify', 'spotify-1', 'https://example.test/me.png', 0, 0), ('identity-lastfm', 'account-1', 'lastfm', 'lastfm-1', 'https://example.test/lastfm.png', 0, 0)",
    )
    .run();
  clock = 1_000;
  requestedPeriod = null;
  requestedPeriods = [];
  storeSummary = summary;
  storeSummaryByPeriod = {};
  storeFailure = null;
});

afterEach(() => test.close());

const run = <A, E>(
  program: (profiles: ProfileServiceShape) => Effect.Effect<A, E>,
) =>
  test.run((sql) =>
    Effect.gen(function* () {
      return yield* program(yield* ProfileService);
    }).pipe(Effect.provide(TestLive), Effect.provideService(SqlClient, sql)),
  );

const claim = (profiles: ProfileServiceShape, name: string, account = "account-1") =>
  profiles.claimUsername(account, name);

const usernameRow = (name: string) =>
  test.database
    .prepare(
      "SELECT name, account_id AS accountId, status, redirect_to AS redirectTo, hold_until AS holdUntil FROM usernames WHERE name = ?",
    )
    .get(name) as
    | {
        name: string;
        accountId: string | null;
        status: string;
        redirectTo: string | null;
        holdUntil: number | null;
      }
    | undefined;

const profileRow = (accountId: string) =>
  test.database
    .prepare(
      "SELECT username, is_public AS isPublic, last_renamed_at AS lastRenamedAt, summary_version AS summaryVersion FROM profiles WHERE account_id = ?",
    )
    .get(accountId) as
    | {
        username: string | null;
        isPublic: number;
        lastRenamedAt: number | null;
        summaryVersion: string | null;
      }
    | undefined;

describe("public profile paths", () => {
  it("reads the name from the profile's own path", () => {
    expect(parsePublicProfilePath("/@melody")).toBe("melody");
    expect(parsePublicProfilePath("/@melody/")).toBe("melody");
    expect(parsePublicProfilePath("/@Melody")).toBe("Melody");
    expect(parsePublicProfilePath("/@m%C3%A9lody")).toBe("mélody");
  });

  it("leaves every other path to its own handler", () => {
    expect(parsePublicProfilePath("/@melody/og.png")).toBeNull();
    expect(parsePublicProfilePath("/@")).toBeNull();
    expect(parsePublicProfilePath("/melody")).toBeNull();
    expect(parsePublicProfilePath("/")).toBeNull();
    expect(parsePublicProfilePath("/@%E0%A4%A")).toBeNull();
  });

  it("builds the path from a name", () => {
    expect(publicProfilePath("melody")).toBe("/@melody");
  });

  it("caches a page but never a miss", () => {
    expect(
      publicProfileCacheHeader({
        _tag: "profile",
        view: {
          username: "melody",
          displayName: "Oscar",
          avatarUrl: null,
          period: "30d",
          periods: ["30d"],
          totals: null,
          topArtists: null,
          topTracks: null,
          summaries: [],
          summaryVersion: "v",
          updatedAt: 0,
        },
      }),
    ).toBe(publicProfileCacheControl);
    expect(publicProfileCacheHeader({ _tag: "redirect", to: "melody_2" })).toBe(
      publicProfileCacheControl,
    );
    expect(publicProfileCacheHeader({ _tag: "not-found" })).toBe(
      publicProfileMissCacheControl,
    );
  });
});

describe("public profile responses", () => {
  it("answers a page with the page cache header", () => {
    const view = {
      username: "melody",
      displayName: "Oscar",
      avatarUrl: null,
      period: "30d" as const,
      periods: ["30d"] as const,
      totals: null,
      topArtists: null,
      topTracks: null,
      summaries: [],
      summaryVersion: "v1",
      updatedAt: 0,
    };

    expect(publicProfileResponse({ _tag: "profile", view })).toEqual({
      status: 200,
      headers: { "cache-control": publicProfileCacheControl },
      view,
    });
  });

  it("redirects to the new name", () => {
    expect(publicProfileResponse({ _tag: "redirect", to: "melody_2" })).toEqual({
      status: 301,
      headers: {
        "cache-control": publicProfileCacheControl,
        location: "/@melody_2",
      },
      view: null,
    });
  });

  it("never caches a miss", () => {
    expect(publicProfileResponse({ _tag: "not-found" })).toEqual({
      status: 404,
      headers: { "cache-control": publicProfileMissCacheControl },
      view: null,
    });
  });
});

describe("publicProfilePage", () => {
  const view = {
    username: "melody",
    displayName: "Oscar",
    avatarUrl: null,
    period: "30d" as const,
    periods: ["30d"] as const,
    totals: null,
    topArtists: null,
    topTracks: null,
    summaries: [],
    summaryVersion: "v1",
    updatedAt: 0,
  };

  it("separates a view, a redirect and a miss for the router", () => {
    expect(publicProfilePage({ _tag: "profile", view })).toEqual({
      _tag: "view",
      view,
      cacheControl: publicProfileCacheControl,
    });
    expect(publicProfilePage({ _tag: "redirect", to: "melody_2" })).toEqual({
      _tag: "redirect",
      location: "/@melody_2",
      cacheControl: publicProfileCacheControl,
    });
    expect(publicProfilePage({ _tag: "not-found" })).toEqual({
      _tag: "miss",
      cacheControl: publicProfileMissCacheControl,
    });
  });
});

describe("summary versions", () => {
  it("round-trips the hash and the moment it was computed", () => {
    const hash = "a".repeat(64);
    const parsed = parseSummaryVersion(`${hash}.abc123`);

    expect(parsed?.hash).toBe(hash);
    expect(parsed?.computedAt).toBe(Number.parseInt("abc123", 36));
  });

  it("refuses a version it cannot read", () => {
    for (const value of [
      "",
      "abc",
      `${"a".repeat(63)}.abc`,
      `${"a".repeat(64)}`,
      `${"a".repeat(64)}.ABC!`,
    ]) {
      expect(parseSummaryVersion(value)).toBeNull();
    }
  });
});

describe("ProfileService settings", () => {
  it("reads the private defaults", async () => {
    const view = await run((profiles) => profiles.get("account-1"));

    expect(view).toEqual({
      username: null,
      isPublic: false,
      showTotals: true,
      showTopArtists: true,
      showTopTracks: true,
      avatarService: null,
      period: "30d",
      periods: ["30d"],
      marketingEmails: true,
      contactEmail: null,
      contactEmailVerified: false,
      nextRenameAt: null,
    });
  });

  it("persists the contact email chosen from a linked identity", async () => {
    const view = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.get("account-1");

        return yield* profiles.update("account-1", {
          contactEmail: "oscar@example.test",
          contactEmailVerified: true,
        });
      }),
    );

    expect(view.contactEmail).toBe("oscar@example.test");
    expect(view.contactEmailVerified).toBe(true);
  });

  it("updates only the settings it is given", async () => {
    const view = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.get("account-1");

        return yield* profiles.update("account-1", {
          isPublic: true,
          avatarService: "spotify",
          period: "1y",
        });
      }),
    );

    expect(view.isPublic).toBe(true);
    expect(view.avatarService).toBe("spotify");
    expect(view.period).toBe("1y");
    expect(view.showTotals).toBe(true);
    expect(view.marketingEmails).toBe(true);
  });

  it("saves the account name with the same call", async () => {
    await run((profiles) =>
      profiles.update("account-1", { displayName: "Dana Lopez" }),
    );

    const row = test.database
      .prepare("SELECT display_name AS displayName FROM accounts WHERE id = 'account-1'")
      .get() as { displayName: string };

    expect(row.displayName).toBe("Dana Lopez");
  });
});

describe("ProfileService claimUsername", () => {
  it("claims a free name for the first time", async () => {
    const result = await run((profiles) => claim(profiles, "Melody"));

    expect(result).toMatchObject({
      _tag: "claimed",
      username: "melody",
      profile: { username: "melody" },
    });
    expect(usernameRow("melody")).toMatchObject({
      accountId: "account-1",
      status: "active",
      redirectTo: null,
      holdUntil: null,
    });
    expect(profileRow("account-1")?.username).toBe("melody");
    expect(profileRow("account-1")?.lastRenamedAt).toBeNull();
  });

  it("reports every validation reason without touching the database", async () => {
    const results = await run((profiles) =>
      Effect.all([
        claim(profiles, "ab"),
        claim(profiles, "melody!"),
        claim(profiles, "melody..99"),
        claim(profiles, "oscar"),
        claim(profiles, "spotifyfan"),
        claim(profiles, "shit"),
      ]),
    );

    expect(results).toEqual([
      { _tag: "invalid", reason: "length" },
      { _tag: "invalid", reason: "characters" },
      { _tag: "invalid", reason: "pattern" },
      { _tag: "invalid", reason: "reserved" },
      { _tag: "invalid", reason: "impersonation" },
      { _tag: "invalid", reason: "profanity" },
    ]);
    expect(usernameRow("oscar")).toBeUndefined();
  });

  it("reports a name another account holds", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody", "account-2");

        return yield* claim(profiles, "melody");
      }),
    );

    expect(result).toEqual({ _tag: "taken" });
    expect(usernameRow("melody")?.accountId).toBe("account-2");
  });

  it("treats claiming your own name as a no-op", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;

        return yield* claim(profiles, "melody");
      }),
    );

    expect(result).toMatchObject({ _tag: "claimed", username: "melody" });
    expect(profileRow("account-1")?.lastRenamedAt).toBeNull();
  });

  it("adopts the name the profile row lost", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        // The two writes are separate statements; a crash between them leaves
        // the name claimed but the profile without one.
        test.database
          .prepare("UPDATE profiles SET username = NULL WHERE account_id = ?")
          .run("account-1");

        return yield* claim(profiles, "melody");
      }),
    );

    expect(result).toMatchObject({ _tag: "claimed", username: "melody" });
    expect(profileRow("account-1")?.username).toBe("melody");
  });

  it("renames and leaves the old name redirecting for 30 days", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;

        return yield* claim(profiles, "melody_2");
      }),
    );

    expect(result).toMatchObject({ _tag: "claimed", username: "melody_2" });
    expect(profileRow("account-1")?.username).toBe("melody_2");
    expect(profileRow("account-1")?.lastRenamedAt).toBe(
      1_000 + renameCooldownMs,
    );
    expect(usernameRow("melody")).toMatchObject({
      accountId: "account-1",
      status: "redirect",
      redirectTo: "melody_2",
      holdUntil: 1_000 + renameCooldownMs + redirectHoldMs,
    });
  });

  it("refuses a rename before the weekly cooldown has elapsed", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");
        clock += renameCooldownMs - 1;

        return yield* claim(profiles, "melody_3");
      }),
    );

    expect(result).toEqual({
      _tag: "cooldown",
      retryAt: 1_000 + 2 * renameCooldownMs,
    });
    expect(profileRow("account-1")?.username).toBe("melody_2");
    expect(usernameRow("melody_3")).toBeUndefined();
  });

  it("allows the next rename once the cooldown has elapsed", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");
        clock += renameCooldownMs;

        return yield* claim(profiles, "melody_3");
      }),
    );

    expect(result).toMatchObject({ _tag: "claimed", username: "melody_3" });
  });

  it("reports the next rename in the settings view", async () => {
    const view = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");

        return yield* profiles.get("account-1");
      }),
    );

    expect(view.nextRenameAt).toBe(1_000 + 2 * renameCooldownMs);
  });

  it("reports availability for free, reserved, taken and own names", async () => {
    const results = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* claim(profiles, "taken", "account-2");

        return yield* Effect.all([
          profiles.availability("free"),
          profiles.availability("oscar"),
          profiles.availability("taken"),
          profiles.availability("melody"),
          profiles.availability("SHIT"),
        ]);
      }),
    );

    expect(results).toEqual([
      { available: true, reason: null },
      { available: false, reason: "reserved" },
      { available: false, reason: null },
      { available: false, reason: null },
      { available: false, reason: "profanity" },
    ]);
  });

  it("holds a deleted account's name for 30 days", async () => {
    const result = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.releaseName("account-1");

        const tooSoon = yield* claim(profiles, "melody", "account-2");

        clock += redirectHoldMs;

        const later = yield* claim(profiles, "melody", "account-2");

        return { tooSoon, later };
      }),
    );

    expect(result.tooSoon).toEqual({ _tag: "taken" });
    expect(result.later).toMatchObject({ _tag: "claimed" });
    expect(usernameRow("melody")?.accountId).toBe("account-2");
    expect(profileRow("account-1")?.username).toBeNull();
  });
});

describe("ProfileService unsetUsername", () => {
  it("holds the name for 30 days and clears the profile", async () => {
    const view = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");

        return yield* profiles.unsetUsername("account-1");
      }),
    );

    expect(view.username).toBeNull();
    expect(view.isPublic).toBe(false);
    expect(view.periods).toEqual(["30d"]);
    expect(profileRow("account-1")?.username).toBeNull();
    expect(profileRow("account-1")?.isPublic).toBe(0);
    expect(usernameRow("melody")).toMatchObject({
      accountId: null,
      status: "held",
      redirectTo: null,
      holdUntil: 1_000 + redirectHoldMs,
    });
    // A held name is unavailable until the hold ends.
    expect(
      await run((profiles) => claim(profiles, "melody", "account-2")),
    ).toEqual({ _tag: "taken" });
  });

  it("is idempotent when the account has no name", async () => {
    const views = await run((profiles) =>
      Effect.gen(function* () {
        return [
          yield* profiles.unsetUsername("account-1"),
          yield* profiles.unsetUsername("account-1"),
        ] as const;
      }),
    );

    expect(views[0].username).toBeNull();
    expect(views[1].username).toBeNull();
    expect(profileRow("account-1")?.username).toBeNull();
  });
});

describe("ProfileService releaseExpired", () => {
  it("frees redirects after their hold", async () => {
    const released = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");

        const early = yield* profiles.releaseExpired;

        clock += redirectHoldMs;

        return { early, late: yield* profiles.releaseExpired };
      }),
    );

    expect(released).toEqual({ early: 0, late: 1 });
    expect(usernameRow("melody")).toBeUndefined();
    expect(usernameRow("melody_2")?.status).toBe("active");
  });
});

describe("ProfileService resolvePublic", () => {
  it("serves an active name even when the legacy is_public flag is off", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        // An account that claimed a name before this rule existed still has
        // the old flag at zero; the active name alone makes the page public.
        test.database
          .prepare("UPDATE profiles SET is_public = 0 WHERE account_id = 'account-1'")
          .run();

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: { username: "melody", periods: ["30d"] },
    });
  });

  it("serves the published summary for the profile's period", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true, period: "1y" });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: {
        username: "melody",
        displayName: "Oscar",
        avatarUrl: null,
        period: "1y",
        totals: {
          listens: 1_200,
          listeningMs: 3_600_000,
          artists: 40,
          streak: { current: 3, longest: 9 },
        },
        topArtists: summary.topArtists,
        topTracks: summary.topTracks,
      },
    });
    expect(requestedPeriod).toBe("1y");
  });

  it("serves every enabled period with its images and a default period", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", {
          periods: ["6m", "all"],
          avatarService: "spotify",
        });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: {
        username: "melody",
        avatarUrl: "https://example.test/me.png",
        period: "6m",
        periods: ["6m", "all"],
        totals: {
          listens: 1_200,
          listeningMs: 3_600_000,
          artists: 40,
          streak: { current: 3, longest: 9 },
        },
        topArtists: summary.topArtists,
        topTracks: summary.topTracks,
        summaries: [
          {
            period: "6m",
            totals: {
              listens: 1_200,
              listeningMs: 3_600_000,
              artists: 40,
              streak: { current: 3, longest: 9 },
            },
            topArtists: summary.topArtists,
            topTracks: summary.topTracks,
          },
          {
            period: "all",
            totals: {
              listens: 1_200,
              listeningMs: 3_600_000,
              artists: 40,
              streak: { current: 3, longest: 9 },
            },
            topArtists: summary.topArtists,
            topTracks: summary.topTracks,
          },
        ],
      },
    });
    expect(requestedPeriods).toEqual(["6m", "all"]);
    // Covers are the store's own columns, carried through both periods.
    expect(resolution._tag === "profile" && resolution.view.topArtists?.[0]?.imageUrl).toBe(
      "https://i.scdn.co/image/artist.jpg",
    );
    expect(resolution._tag === "profile" && resolution.view.topTracks?.[0]?.imageUrl).toBe(
      "https://i.scdn.co/image/track.jpg",
    );
  });

  it("applies the section toggles to every enabled period", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", {
          periods: ["30d", "all"],
          showTotals: false,
          showTopTracks: false,
        });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: {
        totals: null,
        topArtists: summary.topArtists,
        topTracks: null,
        summaries: [
          { period: "30d", totals: null, topTracks: null },
          { period: "all", totals: null, topTracks: null },
        ],
      },
    });
  });

  it("hashes every period, not just the default one", async () => {
    const versions = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { periods: ["30d", "all"] });

        const first = yield* profiles.resolvePublic("melody");

        storeSummaryByPeriod = {
          all: { ...summary, period: "all", listens: 9_999 },
        };
        clock += 60 * 60_000;

        const second = yield* profiles.resolvePublic("melody");

        return {
          first: first._tag === "profile" ? first.view.summaryVersion : null,
          second: second._tag === "profile" ? second.view.summaryVersion : null,
        };
      }),
    );

    expect(versions.first).not.toBeNull();
    expect(versions.second).not.toBeNull();
    expect(versions.second).not.toBe(versions.first);
  });

  it("publishes the avatar of the connection the owner chose", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { avatarService: "lastfm" });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: {
        username: "melody",
        avatarUrl: "https://example.test/lastfm.png",
      },
    });
  });

  it("clears the avatar to initials and recomputes the public version", async () => {
    const versions = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { avatarService: "spotify" });

        const first = yield* profiles.resolvePublic("melody");
        const cleared = yield* profiles.update("account-1", {
          avatarService: null,
        });
        const second = yield* profiles.resolvePublic("melody");

        return {
          first: first._tag === "profile" ? first.view : null,
          cleared,
          second: second._tag === "profile" ? second.view : null,
        };
      }),
    );

    expect(versions.first?.avatarUrl).toBe("https://example.test/me.png");
    expect(versions.cleared?.avatarService).toBeNull();
    // Null is the generated-initials fallback, never another identity's face.
    expect(versions.second?.avatarUrl).toBeNull();
    expect(versions.second?.summaryVersion).not.toBe(
      versions.first?.summaryVersion,
    );
  });

  it("drops every section the owner turned off", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", {
          isPublic: true,
          showTotals: false,
          showTopArtists: false,
          showTopTracks: false,
          avatarService: "spotify",
        });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toMatchObject({
      _tag: "profile",
      view: {
        avatarUrl: "https://example.test/me.png",
        totals: null,
        topArtists: null,
        topTracks: null,
      },
    });
  });

  it("answers a redirect for a former name", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toEqual({ _tag: "redirect", to: "melody_2" });
  });

  it("redirects a former name although the legacy is_public flag is off", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        clock += renameCooldownMs;
        yield* claim(profiles, "melody_2");
        test.database
          .prepare("UPDATE profiles SET is_public = 0 WHERE account_id = 'account-1'")
          .run();

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(resolution).toEqual({ _tag: "redirect", to: "melody_2" });
  });

  it("misses unknown and held names", async () => {
    const resolutions = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.releaseName("account-1");

        return yield* Effect.all([
          profiles.resolvePublic("nobody"),
          profiles.resolvePublic("melody"),
        ]);
      }),
    );

    expect(resolutions).toEqual([
      { _tag: "not-found" },
      { _tag: "not-found" },
    ]);
  });

  it("lowercases the path's name", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });

        return yield* profiles.resolvePublic("Melody");
      }),
    );

    expect(resolution).toMatchObject({ _tag: "profile" });
  });

  it("maps a store failure to a 502-shaped error", async () => {
    const failure = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });
        storeFailure = new Error("store unavailable");

        return yield* profiles.resolvePublic("melody").pipe(
          Effect.match({
            onFailure: (error: UpstreamError) => error,
            onSuccess: () => null,
          }),
        );
      }),
    );

    expect(failure?.service).toBe("user-store");
    // The cause is logged, not returned: a Durable Object rejection can carry
    // internal state the browser must not see.
    expect(failure?.message).toBe("Failed to read the public summary");
  });
});

describe("ProfileService summary version", () => {
  it("writes the version on the first public render", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });

        return yield* profiles.resolvePublic("melody");
      }),
    );

    const stored = profileRow("account-1")?.summaryVersion ?? "";
    const parsed = parseSummaryVersion(stored);

    expect(parsed).not.toBeNull();
    expect(parsed?.computedAt).toBe(clock);
    expect(resolution).toMatchObject({ _tag: "profile" });
    expect(
      resolution._tag === "profile" ? resolution.view.summaryVersion : null,
    ).toBe(stored);
    expect(
      resolution._tag === "profile" ? resolution.view.updatedAt : null,
    ).toBe(clock);
  });

  it("recomputes after a settings change, not after an hour", async () => {
    const versions = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });

        const first = yield* profiles.resolvePublic("melody");
        yield* profiles.update("account-1", { showTopTracks: false });
        const cleared = profileRow("account-1")?.summaryVersion;
        const second = yield* profiles.resolvePublic("melody");

        return {
          first: first._tag === "profile" ? first.view.summaryVersion : null,
          cleared,
          second: second._tag === "profile" ? second.view.summaryVersion : null,
        };
      }),
    );

    expect(versions.cleared).toBeNull();
    expect(versions.first).not.toBeNull();
    expect(versions.second).not.toBe(versions.first);
  });

  it("reuses the stored version for an hour", async () => {
    const versions = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });

        const first = yield* profiles.resolvePublic("melody");

        storeSummary = { ...summary, listens: 9_999 };
        clock += 59 * 60_000;

        const second = yield* profiles.resolvePublic("melody");

        return [first, second] as const;
      }),
    );

    const [first, second] = versions;

    expect(
      first._tag === "profile" ? first.view.summaryVersion : null,
    ).toBe(second._tag === "profile" ? second.view.summaryVersion : null);
    // "Updated X ago" counts from the read whose numbers are shown, not from
    // the page render that reused them.
    expect(second._tag === "profile" ? second.view.updatedAt : null).toBe(
      first._tag === "profile" ? first.view.updatedAt : null,
    );
  });

  it("recomputes after an hour, in a new version", async () => {
    const [first, second] = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });
        const first = yield* profiles.resolvePublic("melody");
        clock += 60 * 60_000;

        return [first, yield* profiles.resolvePublic("melody")] as const;
      }),
    );

    const firstVersion =
      first._tag === "profile" ? first.view.summaryVersion : null;
    const secondVersion =
      second._tag === "profile" ? second.view.summaryVersion : null;

    expect(firstVersion).not.toBe(secondVersion);
    expect(profileRow("account-1")?.summaryVersion).toBe(secondVersion);
  });

  it("ignores a version it cannot parse and replaces it", async () => {
    const resolution = await run((profiles) =>
      Effect.gen(function* () {
        yield* claim(profiles, "melody");
        yield* profiles.update("account-1", { isPublic: true });

        test.database
          .prepare(
            "UPDATE profiles SET summary_version = 'from-an-older-build' WHERE account_id = 'account-1'",
          )
          .run();

        return yield* profiles.resolvePublic("melody");
      }),
    );

    expect(profileRow("account-1")?.summaryVersion).not.toBe(
      "from-an-older-build",
    );
    expect(resolution).toMatchObject({ _tag: "profile" });
  });
});