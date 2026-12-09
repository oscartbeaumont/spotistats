import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Identities, type IdentitiesService } from "./identities";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withIdentities = withService(Identities, Identities.layer);

const run = <A, E>(program: (identities: IdentitiesService) => Effect.Effect<A, E>) =>
  withIdentities(test, program);

const addAccount = (id: string, lastSeenAt = 0) =>
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, 'Oscar', 'UTC', 0, 0, ?)",
    )
    .run(id, lastSeenAt);

const identityCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM identities")
      .get() as { count: number }
  ).count;

const linkSpotify = (
  identities: IdentitiesService,
  accountId: string,
  externalUserId: string,
  now = 1_000,
) =>
  identities.link(
    { accountId, service: "spotify", externalUserId },
    now,
  );

describe("Identities", () => {
  beforeEach(() => {
    addAccount("account-1");
    addAccount("account-2");
  });

  it("links an identity with the documented defaults", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    expect(linked.created).toBe(true);
    expect(linked.identity.accountId).toBe("account-1");
    expect(linked.identity.service).toBe("spotify");
    expect(linked.identity.externalUserId).toBe("oscar");
    expect(linked.identity.displayName).toBeNull();
    expect(linked.identity.email).toBeNull();
    expect(linked.identity.emailVerified).toBe(false);
    expect(linked.identity.avatarUrl).toBeNull();
    expect(linked.identity.scopes).toBe("");
    expect(linked.identity.accessTokenEnc).toBeNull();
    expect(linked.identity.accessExpiresAt).toBeNull();
    expect(linked.identity.refreshTokenEnc).toBeNull();
    expect(linked.identity.status).toBe("active");
    expect(linked.identity.historySync).toBe("off");
    expect(linked.identity.historyConsentedAt).toBeNull();
    expect(linked.identity.syncCursor).toBeNull();
    expect(linked.identity.nextSyncAfter).toBe(0);
    expect(linked.identity.lastSyncAt).toBeNull();
    expect(linked.identity.lastError).toBeNull();
    expect(linked.identity.createdAt).toBe(1_000);
    expect(linked.identity.updatedAt).toBe(1_000);
    expect(linked.identity.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("stores what the callback knows about the identity", async () => {
    const linked = await run((identities) =>
      identities.link(
        {
          accountId: "account-1",
          service: "lastfm",
          externalUserId: "oscar",
          displayName: "oscar",
          email: "oscar@example.test",
          emailVerified: true,
          avatarUrl: "https://example.test/avatar.png",
          scopes: "user:read",
          accessTokenEnc: "v1.sealed",
          accessExpiresAt: 5_000,
          refreshTokenEnc: "v1.refresh",
          historySync: "on",
          historyConsentedAt: 900,
        },
        1_000,
      ),
    );

    expect(linked.identity.displayName).toBe("oscar");
    expect(linked.identity.email).toBe("oscar@example.test");
    expect(linked.identity.emailVerified).toBe(true);
    expect(linked.identity.avatarUrl).toBe("https://example.test/avatar.png");
    expect(linked.identity.scopes).toBe("user:read");
    expect(linked.identity.accessTokenEnc).toBe("v1.sealed");
    expect(linked.identity.accessExpiresAt).toBe(5_000);
    expect(linked.identity.refreshTokenEnc).toBe("v1.refresh");
    expect(linked.identity.historySync).toBe("on");
    expect(linked.identity.historyConsentedAt).toBe(900);
  });

  it("keeps (service, external_user_id) unique across accounts", async () => {
    const first = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    const again = await run((identities) =>
      linkSpotify(identities, "account-2", "oscar", 2_000),
    );

    expect(again.created).toBe(false);
    expect(again.identity.id).toBe(first.identity.id);
    expect(again.identity.accountId).toBe("account-1");
    expect(identityCount()).toBe(1);
  });

  it("treats the same external id on two services as two identities", async () => {
    const [spotify, lastfm] = await run((identities) =>
      Effect.all([
        linkSpotify(identities, "account-1", "oscar"),
        identities.link(
          {
            accountId: "account-1",
            service: "lastfm",
            externalUserId: "oscar",
          },
          2_000,
        ),
      ]),
    );

    expect(spotify.created).toBe(true);
    expect(lastfm.created).toBe(true);
    expect(spotify.identity.id).not.toBe(lastfm.identity.id);
    expect(identityCount()).toBe(2);
  });

  it("reads an identity by id and by external user id", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    const [byId, byExternal, missing] = await run((identities) =>
      Effect.all([
        identities.byId(linked.identity.id),
        identities.byExternal("spotify", "oscar"),
        identities.byExternal("spotify", "nobody"),
      ]),
    );

    expect(byId).toEqual(linked.identity);
    expect(byExternal).toEqual(linked.identity);
    expect(missing).toBeNull();
  });

  it("lists one account's identities oldest first", async () => {
    await run((identities) =>
      Effect.gen(function* () {
        yield* identities.link(
          { accountId: "account-1", service: "spotify", externalUserId: "one" },
          1_000,
        );
        yield* identities.link(
          { accountId: "account-2", service: "spotify", externalUserId: "two" },
          1_500,
        );
        yield* identities.link(
          { accountId: "account-1", service: "lastfm", externalUserId: "three" },
          2_000,
        );
      }),
    );

    const listed = await run((identities) =>
      identities.listByAccount("account-1"),
    );

    expect(listed.map((identity) => identity.externalUserId)).toEqual([
      "one",
      "three",
    ]);
  });

  it("lists only active, consented and due identities in urgency order", async () => {
    await run((identities) =>
      Effect.gen(function* () {
        const due = yield* identities.link(
          { accountId: "account-1", service: "spotify", externalUserId: "due" },
          0,
        );
        const later = yield* identities.link(
          { accountId: "account-1", service: "lastfm", externalUserId: "later" },
          0,
        );
        const paused = yield* identities.link(
          { accountId: "account-1", service: "soundcloud", externalUserId: "paused" },
          0,
        );
        const broken = yield* identities.link(
          { accountId: "account-1", service: "apple-music", externalUserId: "broken" },
          0,
        );
        yield* identities.link(
          { accountId: "account-1", service: "youtube-music", externalUserId: "off" },
          0,
        );

        yield* identities.setHistorySync(due.identity.id, "on", 0, 0);
        yield* identities.recordSyncSuccess(
          due.identity.id,
          { cursor: null, nextSyncAfter: 500 },
          0,
        );
        yield* identities.setHistorySync(later.identity.id, "on", 0, 0);
        yield* identities.recordSyncSuccess(
          later.identity.id,
          { cursor: null, nextSyncAfter: 900 },
          0,
        );
        yield* identities.setHistorySync(paused.identity.id, "on", 0, 0);
        yield* identities.recordSyncSuccess(
          paused.identity.id,
          { cursor: null, nextSyncAfter: 100 },
          0,
        );
        yield* identities.setHistorySync(paused.identity.id, "paused", null, 0);
        yield* identities.setHistorySync(broken.identity.id, "on", 0, 0);
        yield* identities.recordSyncSuccess(
          broken.identity.id,
          { cursor: null, nextSyncAfter: 100 },
          0,
        );
        yield* identities.setStatus(broken.identity.id, "reauth_required", "gone", 0);
      }),
    );

    const due = await run((identities) => identities.due(1_000, 10));
    const limited = await run((identities) => identities.due(1_000, 1));

    expect(due.map((identity) => identity.externalUserId)).toEqual([
      "due",
      "later",
    ]);
    expect(limited.map((identity) => identity.externalUserId)).toEqual(["due"]);
  });


  it("does not schedule or resume identities of a deleted account", async () => {
    const linked = await run((identities) =>
      Effect.gen(function* () {
        const due = yield* identities.link(
          {
            accountId: "account-1",
            service: "spotify",
            externalUserId: "gone",
            historySync: "on",
          },
          0,
        );
        const paused = yield* identities.link(
          {
            accountId: "account-1",
            service: "lastfm",
            externalUserId: "paused-gone",
            historySync: "paused",
          },
          0,
        );

        return [due, paused] as const;
      }),
    );

    test.database
      .prepare("UPDATE accounts SET deleted_at = 500 WHERE id = 'account-1'")
      .run();

    expect(await run((identities) => identities.due(1_000, 10))).toEqual([]);
    expect(
      await run((identities) =>
        identities.resumeRecentlySeen(0, 1_000, ["lastfm"]),
      ),
    ).toBe(0);
    expect(
      await run((identities) => identities.byId(linked[1].identity.id)),
    ).toMatchObject({ historySync: "paused" });
  });
  it("refreshes the display fields without touching tokens", async () => {
    const linked = await run((identities) =>
      identities.link(
        {
          accountId: "account-1",
          service: "spotify",
          externalUserId: "oscar",
          accessTokenEnc: "v1.access",
        },
        1_000,
      ),
    );

    const updated = await run((identities) =>
      Effect.gen(function* () {
        const complete = yield* identities.updateProfile(
          linked.identity.id,
          {
            displayName: "Oscar",
            email: "oscar@example.test",
            emailVerified: true,
            avatarUrl: null,
          },
          2_000,
        );
        const missing = yield* identities.updateProfile(
          "nope",
          {
            displayName: null,
            email: null,
            emailVerified: false,
            avatarUrl: null,
          },
          2_000,
        );

        return { complete, missing } as const;
      }),
    );

    const stored = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(updated).toEqual({ complete: true, missing: false });
    expect(stored?.displayName).toBe("Oscar");
    expect(stored?.email).toBe("oscar@example.test");
    expect(stored?.emailVerified).toBe(true);
    expect(stored?.accessTokenEnc).toBe("v1.access");
    expect(stored?.updatedAt).toBe(2_000);
  });

  it("rotates tokens and keeps a refresh token the provider did not resend", async () => {
    const linked = await run((identities) =>
      identities.link(
        {
          accountId: "account-1",
          service: "spotify",
          externalUserId: "oscar",
          accessTokenEnc: "v1.old-access",
          accessExpiresAt: 1_500,
          refreshTokenEnc: "v1.old-refresh",
        },
        1_000,
      ),
    );

    await run((identities) =>
      identities.updateTokens(
        linked.identity.id,
        { accessTokenEnc: "v1.new-access", accessExpiresAt: 9_000 },
        2_000,
      ),
    );

    const rotated = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(rotated?.accessTokenEnc).toBe("v1.new-access");
    expect(rotated?.accessExpiresAt).toBe(9_000);
    expect(rotated?.refreshTokenEnc).toBe("v1.old-refresh");

    await run((identities) =>
      identities.updateTokens(
        linked.identity.id,
        {
          accessTokenEnc: "v1.newer-access",
          accessExpiresAt: 10_000,
          refreshTokenEnc: "v1.new-refresh",
        },
        3_000,
      ),
    );

    const rerotated = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(rerotated?.refreshTokenEnc).toBe("v1.new-refresh");
  });

  it("updates scopes and status", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    await run((identities) =>
      Effect.gen(function* () {
        yield* identities.updateScopes(
          linked.identity.id,
          "user-read-recently-played playlist-modify-private",
          2_000,
        );
        yield* identities.setStatus(
          linked.identity.id,
          "reauth_required",
          "Spotify said 401",
          3_000,
        );
      }),
    );

    const stored = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(stored?.scopes).toBe(
      "user-read-recently-played playlist-modify-private",
    );
    expect(stored?.status).toBe("reauth_required");
    expect(stored?.lastError).toBe("Spotify said 401");
  });

  it("records consent once and keeps it when sync is turned off", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    const [on, off] = await run((identities) =>
      Effect.gen(function* () {
        const on = yield* identities.setHistorySync(
          linked.identity.id,
          "on",
          2_000,
          2_000,
        );
        const off = yield* identities.setHistorySync(
          linked.identity.id,
          "off",
          null,
          3_000,
        );

        return [on, off] as const;
      }),
    );

    const stored = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect([on, off]).toEqual([true, true]);
    expect(stored?.historySync).toBe("off");
    expect(stored?.historyConsentedAt).toBe(2_000);
  });

  it("records sync success and clears the previous error", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    await run((identities) =>
      Effect.gen(function* () {
        yield* identities.recordSyncFailure(
          linked.identity.id,
          { message: "rate limited", nextSyncAfter: 5_000 },
          2_000,
        );
        yield* identities.recordSyncSuccess(
          linked.identity.id,
          { cursor: "1767225600000", nextSyncAfter: 6_000 },
          3_000,
        );
      }),
    );

    const stored = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(stored?.syncCursor).toBe("1767225600000");
    expect(stored?.lastSyncAt).toBe(3_000);
    expect(stored?.nextSyncAfter).toBe(6_000);
    expect(stored?.lastError).toBeNull();
  });

  it("records a sync failure without moving the cursor", async () => {
    const linked = await run((identities) =>
      identities.link(
        {
          accountId: "account-1",
          service: "spotify",
          externalUserId: "oscar",
          historySync: "on",
        },
        1_000,
      ),
    );

    await run((identities) =>
      identities.recordSyncSuccess(
        linked.identity.id,
        { cursor: "1000", nextSyncAfter: 2_000 },
        2_000,
      ),
    );

    await run((identities) =>
      identities.recordSyncFailure(
        linked.identity.id,
        { message: "Spotify said 503", nextSyncAfter: 9_000 },
        3_000,
      ),
    );

    const stored = await run((identities) =>
      identities.byId(linked.identity.id),
    );

    expect(stored?.lastError).toBe("Spotify said 503");
    expect(stored?.nextSyncAfter).toBe(9_000);
    expect(stored?.syncCursor).toBe("1000");
    expect(stored?.lastSyncAt).toBe(2_000);
  });

  it("pauses the sync of accounts nobody has visited for six months", async () => {
    test.database
      .prepare("UPDATE accounts SET last_seen_at = 100 WHERE id = 'account-1'")
      .run();
    test.database
      .prepare("UPDATE accounts SET last_seen_at = 900 WHERE id = 'account-2'")
      .run();

    const [stale, fresh] = await run((identities) =>
      Effect.gen(function* () {
        const stale = yield* identities.link(
          {
            accountId: "account-1",
            service: "spotify",
            externalUserId: "stale",
            historySync: "on",
          },
          0,
        );
        const fresh = yield* identities.link(
          {
            accountId: "account-2",
            service: "spotify",
            externalUserId: "fresh",
            historySync: "on",
          },
          0,
        );

        return [stale, fresh] as const;
      }),
    );

    const paused = await run((identities) =>
      identities.pauseInactive(500, 1_000, ["spotify"]),
    );

    const [staleAfter, freshAfter] = await run((identities) =>
      Effect.all([
        identities.byId(stale.identity.id),
        identities.byId(fresh.identity.id),
      ]),
    );

    expect(paused).toBe(1);
    expect(staleAfter?.historySync).toBe("paused");
    expect(freshAfter?.historySync).toBe("on");
  });

  it("filters the due list by the services the build can sync", async () => {
    const [spotify, lastfm] = await run((identities) =>
      Effect.gen(function* () {
        const spotify = yield* identities.link(
          {
            accountId: "account-1",
            service: "spotify",
            externalUserId: "spotify",
            historySync: "on",
          },
          0,
        );
        const lastfm = yield* identities.link(
          {
            accountId: "account-2",
            service: "lastfm",
            externalUserId: "lastfm",
            historySync: "on",
          },
          0,
        );

        return [spotify, lastfm] as const;
      }),
    );

    const onlySpotify = await run((identities) =>
      identities.due(1_000, 10, ["spotify"]),
    );
    const none = await run((identities) => identities.due(1_000, 10, []));

    expect(onlySpotify.map((identity) => identity.id)).toEqual([
      spotify.identity.id,
    ]);
    expect(none).toEqual([]);

    const both = await run((identities) => identities.due(1_000, 10));

    expect(both).toHaveLength(2);

    void lastfm;
  });

  it("resumes paused syncs only for accounts that came back", async () => {
    test.database
      .prepare("UPDATE accounts SET last_seen_at = 100 WHERE id = 'account-1'")
      .run();
    test.database
      .prepare("UPDATE accounts SET last_seen_at = 5_000 WHERE id = 'account-2'")
      .run();

    const [stale, fresh] = await run((identities) =>
      Effect.gen(function* () {
        const stale = yield* identities.link(
          {
            accountId: "account-1",
            service: "spotify",
            externalUserId: "stale",
            historySync: "paused",
          },
          0,
        );
        const fresh = yield* identities.link(
          {
            accountId: "account-2",
            service: "lastfm",
            externalUserId: "fresh",
            historySync: "paused",
          },
          0,
        );

        return [stale, fresh] as const;
      }),
    );

    const resumed = await run((identities) =>
      identities.resumeRecentlySeen(1_000, 6_000, ["spotify", "lastfm"]),
    );

    const [staleAfter, freshAfter] = await run((identities) =>
      Effect.all([
        identities.byId(stale.identity.id),
        identities.byId(fresh.identity.id),
      ]),
    );

    expect(resumed).toBe(1);
    expect(staleAfter?.historySync).toBe("paused");
    expect(freshAfter?.historySync).toBe("on");

    // Both accounts visited, but only Spotify is being resumed: a service the
    // engine cannot sync must not be modified.
    await run((identities) =>
      identities.setHistorySync(fresh.identity.id, "paused", null, 6_000),
    );
    await run((identities) =>
      identities.resumeRecentlySeen(1_000, 7_000, ["spotify"]),
    );
    const untouched = await run((identities) =>
      identities.byId(fresh.identity.id),
    );

    expect(untouched?.historySync).toBe("paused");
  });

  it("lists only the credentials that lapse before the warning window", async () => {
    const [apple, spotify] = await run((identities) =>
      Effect.gen(function* () {
        const apple = yield* identities.link(
          {
            accountId: "account-1",
            service: "apple-music",
            externalUserId: "apple",
            accessExpiresAt: 4_000,
          },
          0,
        );
        const spotify = yield* identities.link(
          {
            accountId: "account-2",
            service: "spotify",
            externalUserId: "spotify",
            accessExpiresAt: 4_000,
          },
          0,
        );

        return [apple, spotify] as const;
      }),
    );

    const expiring = await run((identities) =>
      identities.expiringAccessTokens(["apple-music"], 5_000),
    );

    expect(expiring.map((identity) => identity.id)).toEqual([
      apple.identity.id,
    ]);
    expect(expiring[0]?.accessExpiresAt).toBe(4_000);
    expect(spotify.identity.id).toBeTruthy();
  });

  it("does not list a credential expiring past the window", async () => {
    await run((identities) =>
      identities.link(
        {
          accountId: "account-1",
          service: "apple-music",
          externalUserId: "apple",
          accessExpiresAt: 9_000,
        },
        0,
      ),
    );

    const expiring = await run((identities) =>
      identities.expiringAccessTokens(["apple-music"], 5_000),
    );

    expect(expiring).toEqual([]);
  });

  it("removes an identity", async () => {
    const linked = await run((identities) =>
      linkSpotify(identities, "account-1", "oscar"),
    );

    const [removed, again] = await run((identities) =>
      Effect.gen(function* () {
        const removed = yield* identities.remove(linked.identity.id);
        const again = yield* identities.remove(linked.identity.id);

        return [removed, again] as const;
      }),
    );

    expect([removed, again]).toEqual([true, false]);
    expect(identityCount()).toBe(0);
  });
});
