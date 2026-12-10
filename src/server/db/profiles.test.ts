import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseProfilePeriods, Profiles, type ProfilesService } from "./profiles";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, avatar_url, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'https://example.test/me.png', 'UTC', 0, 0, 0)",
    )
    .run();
});

afterEach(() => test.close());

const withProfiles = withService(Profiles, Profiles.layer);

const run = <A, E>(program: (profiles: ProfilesService) => Effect.Effect<A, E>) =>
  withProfiles(test, program);

describe("parseProfilePeriods", () => {
  it("drops duplicates and unknown periods, and falls back to the default", () => {
    expect(parseProfilePeriods('["30d", "6m", "30d"]', "30d")).toEqual([
      "30d",
      "6m",
    ]);
    expect(parseProfilePeriods('["2y", "6m"]', "1y")).toEqual(["6m"]);
    expect(parseProfilePeriods("not-json", "1y")).toEqual(["1y"]);
    expect(parseProfilePeriods("[]", "all")).toEqual(["all"]);
  });
});

describe("Profiles", () => {
  it("creates a private profile with the documented defaults", async () => {
    const profile = await run((profiles) => profiles.ensure("account-1", 1_000));

    expect(profile).toEqual({
      accountId: "account-1",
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
      summaryVersion: null,
      lastRenamedAt: null,
      updatedAt: 1_000,
    });
  });

  it("keeps the existing profile when ensured twice", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));
    await run((profiles) =>
      profiles.update("account-1", { isPublic: true }, 2_000),
    );

    const profile = await run((profiles) => profiles.ensure("account-1", 3_000));

    expect(profile.isPublic).toBe(true);
    expect(profile.updatedAt).toBe(2_000);
  });

  it("reads an existing profile and misses unknown accounts", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const [found, missing] = await run((profiles) =>
      Effect.all([
        profiles.byAccount("account-1"),
        profiles.byAccount("nope"),
      ]),
    );

    expect(found?.accountId).toBe("account-1");
    expect(missing).toBeNull();
  });

  it("keeps period and periods in sync when the list changes", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update(
        "account-1",
        { period: "all", periods: ["6m", "all"] },
        2_000,
      ),
    );

    expect(profile?.period).toBe("6m");
    expect(profile?.periods).toEqual(["6m", "all"]);
  });

  it("publishes one period when a legacy caller only sends period", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update("account-1", { period: "1y" }, 2_000),
    );

    expect(profile?.period).toBe("1y");
    expect(profile?.periods).toEqual(["1y"]);
  });

  it("keeps is_public in sync with the claimed name", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const [claimed, cleared] = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.setUsername("account-1", "oscar", 2_000);
        const claimed = yield* profiles.byAccount("account-1");
        yield* profiles.setUsername("account-1", null, 3_000);

        return [claimed, yield* profiles.byAccount("account-1")] as const;
      }),
    );

    expect(claimed?.isPublic).toBe(true);
    expect(cleared?.isPublic).toBe(false);
  });

  it("updates only the settings it is given", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update(
        "account-1",
        { isPublic: true, avatarService: "spotify", period: "1y" },
        2_000,
      ),
    );

    expect(profile?.isPublic).toBe(true);
    expect(profile?.avatarService).toBe("spotify");
    expect(profile?.period).toBe("1y");
    expect(profile?.showTotals).toBe(true);
    expect(profile?.showTopArtists).toBe(true);
    expect(profile?.showTopTracks).toBe(true);
    expect(profile?.marketingEmails).toBe(true);
    expect(profile?.updatedAt).toBe(2_000);
  });

  it("clears the avatar service back to the generated default", async () => {
    const profile = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.update(
          "account-1",
          { avatarService: "spotify" },
          2_000,
        );

        return yield* profiles.update(
          "account-1",
          { avatarService: null },
          3_000,
        );
      }),
    );

    expect(profile?.avatarService).toBeNull();
    expect(profile?.updatedAt).toBe(3_000);
  });

  it("sets the avatar service for a sign-in, and only for a real profile", async () => {
    const [set, chosen, cleared, after, missing] = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);

        const set = yield* profiles.setAvatarService(
          "account-1",
          "spotify",
          2_000,
        );
        const chosen = yield* profiles.byAccount("account-1");
        const cleared = yield* profiles.setAvatarService(
          "account-1",
          null,
          3_000,
        );
        const after = yield* profiles.byAccount("account-1");
        const missing = yield* profiles.setAvatarService(
          "nope",
          "spotify",
          4_000,
        );

        return [
          set,
          chosen?.avatarService,
          cleared,
          after?.avatarService,
          missing,
        ] as const;
      }),
    );

    expect([set, chosen, cleared, after, missing]).toEqual([
      true,
      "spotify",
      true,
      null,
      false,
    ]);
  });

  it("turns marketing emails off without touching the other settings", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update("account-1", { marketingEmails: false }, 2_000),
    );

    expect(profile?.marketingEmails).toBe(false);
    expect(profile?.isPublic).toBe(false);
    expect(profile?.showTotals).toBe(true);
  });

  it("stores a contact email and its verification", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update(
        "account-1",
        {
          contactEmail: "oscar@example.test",
          contactEmailVerified: true,
        },
        2_000,
      ),
    );

    expect(profile?.contactEmail).toBe("oscar@example.test");
    expect(profile?.contactEmailVerified).toBe(true);
    expect(profile?.marketingEmails).toBe(true);
  });

  it("clears a contact email and its verification", async () => {
    const profile = await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.update(
          "account-1",
          { contactEmail: "oscar@example.test", contactEmailVerified: true },
          2_000,
        );

        return yield* profiles.update(
          "account-1",
          { contactEmail: null, contactEmailVerified: false },
          3_000,
        );
      }),
    );

    expect(profile?.contactEmail).toBeNull();
    expect(profile?.contactEmailVerified).toBe(false);
  });

  it("fills an empty contact email from a linked provider", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const filled = await run((profiles) =>
      profiles.setContactEmailIfEmpty(
        "account-1",
        "  ada@example.test ",
        true,
        2_000,
      ),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect(filled).toBe(true);
    expect(profile?.contactEmail).toBe("ada@example.test");
    expect(profile?.contactEmailVerified).toBe(true);
    expect(profile?.updatedAt).toBe(2_000);
  });

  it("keeps a contact email the user already chose", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.update(
          "account-1",
          { contactEmail: "chosen@example.test" },
          2_000,
        );
      }),
    );

    const filled = await run((profiles) =>
      profiles.setContactEmailIfEmpty(
        "account-1",
        "provider@example.test",
        true,
        3_000,
      ),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect(filled).toBe(false);
    expect(profile?.contactEmail).toBe("chosen@example.test");
    expect(profile?.contactEmailVerified).toBe(false);
    expect(profile?.updatedAt).toBe(2_000);
  });

  it("ignores a blank address and an account without a profile", async () => {
    const [missingProfile, blank] = await run((profiles) =>
      Effect.all([
        profiles.setContactEmailIfEmpty(
          "nope",
          "ada@example.test",
          false,
          1_000,
        ),
        profiles.setContactEmailIfEmpty("account-1", "   ", false, 1_000),
      ]),
    );

    expect([missingProfile, blank]).toEqual([false, false]);
  });

  it("can hide everything and go back to private", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const profile = await run((profiles) =>
      profiles.update(
        "account-1",
        {
          isPublic: false,
          showTotals: false,
          showTopArtists: false,
          showTopTracks: false,
        },
        2_000,
      ),
    );

    expect(profile?.isPublic).toBe(false);
    expect(profile?.showTotals).toBe(false);
    expect(profile?.showTopArtists).toBe(false);
    expect(profile?.showTopTracks).toBe(false);
  });

  it("returns null when updating an account without a profile", async () => {
    const profile = await run((profiles) =>
      profiles.update("nope", { isPublic: true }, 1_000),
    );

    expect(profile).toBeNull();
  });

  it("reads the public page's profile, account and name in one go", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.setUsername("account-1", "oscar", 2_000);
      }),
    );

    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, created_at) VALUES ('oscar', 'account-1', 'active', 2_000)",
      )
      .run();

    const page = await run((profiles) => profiles.byUsername("oscar"));

    expect(page?.profile.accountId).toBe("account-1");
    // setUsername keeps the legacy column in step with the active name.
    expect(page?.profile.isPublic).toBe(true);
    // No connection is selected and no identity has a picture, so the page
    // draws initials: accounts.avatar_url is not the public avatar any more.
    expect(page?.account).toEqual({
      id: "account-1",
      displayName: "Oscar",
      avatarUrl: null,
    });
    expect(page?.username).toEqual({
      name: "oscar",
      accountId: "account-1",
      status: "active",
      redirectTo: null,
      holdUntil: null,
      createdAt: 2_000,
    });
  });

  it("takes the public avatar from the selected identity, not the earliest one", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.setUsername("account-1", "oscar", 2_000);
        yield* profiles.setAvatarService("account-1", "lastfm", 2_000);
      }),
    );

    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, created_at) VALUES ('oscar', 'account-1', 'active', 2_000)",
      )
      .run();
    test.database
      .prepare(
        "INSERT INTO identities (id, account_id, service, external_user_id, avatar_url, created_at, updated_at) VALUES ('identity-spotify', 'account-1', 'spotify', 'spotify-1', 'https://example.test/spotify.png', 1, 1), ('identity-lastfm', 'account-1', 'lastfm', 'lastfm-1', 'https://example.test/lastfm.png', 2, 2), ('identity-null', 'account-1', 'soundcloud', 'soundcloud-1', NULL, 0, 0)",
      )
      .run();

    const page = await run((profiles) => profiles.byUsername("oscar"));

    expect(page?.account.avatarUrl).toBe("https://example.test/lastfm.png");
  });

  it("falls back to no avatar when the selected identity has none", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.setUsername("account-1", "oscar", 2_000);
        yield* profiles.setAvatarService("account-1", "soundcloud", 2_000);
      }),
    );

    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, created_at) VALUES ('oscar', 'account-1', 'active', 2_000)",
      )
      .run();
    test.database
      .prepare(
        "INSERT INTO identities (id, account_id, service, external_user_id, avatar_url, created_at, updated_at) VALUES ('identity-null', 'account-1', 'soundcloud', 'soundcloud-1', NULL, 0, 0), ('identity-spotify', 'account-1', 'spotify', 'spotify-1', 'https://example.test/spotify.png', 1, 1)",
      )
      .run();

    const page = await run((profiles) => profiles.byUsername("oscar"));

    // A selected service without a picture does not borrow another one.
    expect(page?.account.avatarUrl).toBeNull();
  });

  it("reports a redirecting name so the page can 301", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.setUsername("account-1", "new", 2_000);
      }),
    );

    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at) VALUES ('old', 'account-1', 'redirect', 'new', 900, 0)",
      )
      .run();

    const page = await run((profiles) => profiles.byUsername("old"));

    expect(page?.username.status).toBe("redirect");
    expect(page?.username.redirectTo).toBe("new");
    expect(page?.username.holdUntil).toBe(900);
  });

  it("hides the profile of a deleted account", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, created_at) VALUES ('oscar', 'account-1', 'active', 0)",
      )
      .run();
    test.database
      .prepare("UPDATE accounts SET deleted_at = 5_000 WHERE id = 'account-1'")
      .run();

    const page = await run((profiles) => profiles.byUsername("oscar"));

    expect(page).toBeNull();
  });

  it("misses unknown usernames", async () => {
    const page = await run((profiles) => profiles.byUsername("nobody"));

    expect(page).toBeNull();
  });

  it("records a rename's cooldown", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const [renamed, missing] = await run((profiles) =>
      Effect.all([
        profiles.markRenamed("account-1", "oscar", 2_000),
        profiles.markRenamed("nope", "oscar", 2_000),
      ]),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect([renamed, missing]).toEqual([true, false]);
    expect(profile?.username).toBe("oscar");
    expect(profile?.lastRenamedAt).toBe(2_000);
  });

  it("clears the username when an account is released", async () => {
    await run((profiles) =>
      Effect.gen(function* () {
        yield* profiles.ensure("account-1", 1_000);
        yield* profiles.setUsername("account-1", "oscar", 2_000);
        yield* profiles.setUsername("account-1", null, 3_000);
      }),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect(profile?.username).toBeNull();
    expect(profile?.updatedAt).toBe(3_000);
  });

  it("stores the summary version that busts the OG cache", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));

    const [stored, missing] = await run((profiles) =>
      Effect.all([
        profiles.setSummaryVersion("account-1", "abc123", 2_000),
        profiles.setSummaryVersion("nope", "abc123", 2_000),
      ]),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect([stored, missing]).toEqual([true, false]);
    expect(profile?.summaryVersion).toBe("abc123");
  });

  it("clears the summary version when the history changes", async () => {
    await run((profiles) => profiles.ensure("account-1", 1_000));
    await run((profiles) =>
      profiles.setSummaryVersion("account-1", "abc123", 2_000),
    );

    const cleared = await run((profiles) =>
      profiles.clearSummaryVersion("account-1", 3_000),
    );

    const profile = await run((profiles) => profiles.byAccount("account-1"));

    expect(cleared).toBe(true);
    expect(profile?.summaryVersion).toBeNull();
    expect(profile?.updatedAt).toBe(3_000);
  });
});
