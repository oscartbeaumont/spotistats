import { describe, expect, it } from "vitest";

import type { Capabilities, SessionIdentity } from "~/api";

import {
  accountConfirmMatches,
  connectionState,
  contactEmailOptions,
  contactEmailVerificationLabel,
  defaultContactEmailOption,
  normaliseContactEmail,
  connectionStatusLabel,
  formatAddedDate,
  formatCount,
  formatListeningHours,
  historySyncCopy,
  permissionLabel,
  periodLabels,
  publicProfilePathFor,
  relativeTime,
  togglePublicPeriod,
  usernameReasonMessage,
} from "./settings";

const identity = (
  overrides: Partial<Pick<SessionIdentity, "status" | "historySync" | "lastSyncAt">> = {},
): Pick<SessionIdentity, "status" | "historySync" | "lastSyncAt"> => ({
  status: "active",
  historySync: "on",
  lastSyncAt: null,
  ...overrides,
});

const capabilities = (playlists: Capabilities["library"]["playlists"]): Capabilities => ({
  signIn: true,
  history: { api: "exact", backfill: false, fileImport: true },
  nowPlaying: true,
  topLists: "full",
  library: {
    playlists,
    likedTracks: playlists,
    savedAlbums: playlists,
    followedArtists: playlists,
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
});

describe("usernameReasonMessage", () => {
  it("has friendly copy for every reason the validator returns", () => {
    const messages = (
      ["length", "characters", "pattern", "reserved", "impersonation", "profanity"] as const
    ).map(usernameReasonMessage);

    for (const message of messages) {
      expect(message.length).toBeGreaterThan(0);
    }

    expect(new Set(messages).size).toBe(messages.length);
    expect(usernameReasonMessage("length")).toContain("3 and 20");
    expect(usernameReasonMessage("impersonation")).toContain("official");
  });
});

describe("connectionState", () => {
  it("puts a disabled feature first, then a dead credential, then a pause", () => {
    expect(connectionState(identity({ status: "reauth_required" }), false)).toBe(
      "offline",
    );
    expect(connectionState(identity({ status: "reauth_required" }), true)).toBe(
      "needs-reconnect",
    );
    expect(connectionState(identity({ status: "revoked" }), true)).toBe(
      "needs-reconnect",
    );
    expect(connectionState(identity({ historySync: "paused" }), true)).toBe(
      "paused",
    );
    expect(connectionState(identity({ historySync: "off" }), true)).toBe(
      "connected",
    );
  });

  it("labels each state the way the card shows it", () => {
    expect(connectionStatusLabel("connected")).toBe("Connected");
    expect(connectionStatusLabel("needs-reconnect")).toBe("Needs reconnect");
    expect(connectionStatusLabel("paused")).toBe("Paused");
    expect(connectionStatusLabel("offline")).toBe("Paused");
  });
});

describe("historySyncCopy", () => {
  const now = Date.UTC(2026, 11, 8, 12);

  it("explains a service that is off for everyone", () => {
    expect(
      historySyncCopy(
        identity({ historySync: "on" }),
        "offline",
        "Last.fm",
        { canSync: true, canWrite: true },
        now,
      ),
    ).toBe("Last.fm is unavailable right now, so nothing is syncing.");
  });

  it("asks for a reconnect before anything else", () => {
    expect(
      historySyncCopy(
        identity({ status: "reauth_required" }),
        "needs-reconnect",
        "Apple Music",
        { canSync: true, canWrite: true },
        now,
      ),
    ).toBe("History sync paused — reconnect to resume.");
  });

  it("names when an inactive connection was paused", () => {
    expect(
      historySyncCopy(
        identity({ historySync: "paused", lastSyncAt: Date.UTC(2025, 11, 3, 9) }),
        "paused",
        "Apple Music",
        { canSync: true, canWrite: true },
        now,
      ),
    ).toBe("History sync paused since 3 Dec.");
  });

  it("says when the last sync happened, or that one is due", () => {
    expect(
      historySyncCopy(
        identity({ lastSyncAt: now - 2 * 60_000 }),
        "connected",
        "Spotify",
        { canSync: true, canWrite: true },
        now,
      ),
    ).toBe("History sync on · last sync 2 minutes ago");

    expect(
      historySyncCopy(identity(), "connected", "Spotify", { canSync: true, canWrite: true }, now),
    ).toBe("History sync on · waiting for the first sync");
  });

  it("explains a service with no history or a switch that is off", () => {
    expect(
      historySyncCopy(
        identity({ historySync: "off" }),
        "connected",
        "YouTube Music",
        { canSync: false, canWrite: true },
        now,
      ),
    ).toBe("History sync off — this service writes playlists only.");

    expect(
      historySyncCopy(
        identity({ historySync: "off" }),
        "connected",
        "SoundCloud",
        { canSync: false, canWrite: false },
        now,
      ),
    ).toBe("History sync off — this service has no listening history.");

    expect(
      historySyncCopy(
        identity({ historySync: "off" }),
        "connected",
        "Spotify",
        { canSync: true, canWrite: true },
        now,
      ),
    ).toBe("History sync off · new plays are not recorded");
  });
});

describe("relativeTime", () => {
  const now = Date.UTC(2026, 11, 8, 12);

  it("uses the largest unit that still reads precisely", () => {
    expect(relativeTime(now - 10_000, now)).toBe("just now");
    expect(relativeTime(now - 60_000, now)).toBe("1 minute ago");
    expect(relativeTime(now - 12 * 60_000, now)).toBe("12 minutes ago");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 hours ago");
    expect(relativeTime(now - 26 * 3_600_000, now)).toBe("1 day ago");
    expect(relativeTime(now - 5 * 86_400_000, now)).toBe("5 days ago");
  });
});

describe("permissionLabel", () => {
  it("distinguishes a write capability from the consent actually granted", () => {
    expect(permissionLabel(capabilities("readwrite"), true)).toBe(
      "Can create playlists",
    );
    expect(permissionLabel(capabilities("readwrite"), false)).toBe("Read only");
    expect(permissionLabel(capabilities("none"), true)).toBe("Read only");
  });
});

describe("accountConfirmMatches", () => {
  it("matches the username case-insensitively and trims", () => {
    expect(accountConfirmMatches(" DanaLopez ", "danalopez")).toBe(true);
    expect(accountConfirmMatches("dana", "danalopez")).toBe(false);
  });

  it("accepts the word delete with or without a username", () => {
    expect(accountConfirmMatches("delete", "danalopez")).toBe(true);
    expect(accountConfirmMatches(" DELETE ", "danalopez")).toBe(true);
    expect(accountConfirmMatches("delete", null)).toBe(true);
    expect(accountConfirmMatches("DELETE", null)).toBe(true);
    expect(accountConfirmMatches("danalopez", null)).toBe(false);
  });

  it("still rejects any other word", () => {
    expect(accountConfirmMatches("delete-account", "danalopez")).toBe(false);
    expect(accountConfirmMatches("", "danalopez")).toBe(false);
  });
});

describe("formatting", () => {
  it("formats counts, hours, dates and periods for the preview", () => {
    expect(formatCount(1734)).toBe("1,734");
    expect(formatListeningHours(83.94 * 3_600_000)).toBe("83.9h");
    expect(formatAddedDate(Date.UTC(2024, 2, 14))).toBe("14 Mar 2024");
    expect(periodLabels["30d"]).toBe("30 days");
    expect(periodLabels.all).toBe("All time");
    expect(publicProfilePathFor("danalopez")).toBe("/@danalopez");
  });
});

describe("normaliseContactEmail", () => {
  it("trims a usable address and preserves its case", () => {
    expect(normaliseContactEmail("  Oscar@Example.com ")).toEqual({
      ok: true,
      email: "Oscar@Example.com",
    });
  });

  it("treats empty input as clearing the address", () => {
    expect(normaliseContactEmail("   ")).toEqual({ ok: true, email: null });
    expect(normaliseContactEmail(null)).toEqual({ ok: true, email: null });
  });

  it("refuses obvious garbage", () => {
    for (const value of [
      "not-an-email",
      "one@two@example.com",
      "@example.com",
      "oscar@",
      "oscar @example.com",
      `${"a".repeat(250)}@example.com`,
    ]) {
      expect(normaliseContactEmail(value)).toEqual({ ok: false });
    }
  });
});

describe("contactEmailOptions", () => {
  it("dedupes addresses case-insensitively and prefers the verified row", () => {
    const options = contactEmailOptions([
      {
        service: "spotify",
        email: "oscar@example.com",
        emailVerified: false,
      },
      {
        service: "youtube-music",
        email: "Oscar@Example.com",
        emailVerified: true,
      },
      { service: "lastfm", email: null, emailVerified: false },
    ]);

    expect(options).toEqual([
      {
        email: "Oscar@Example.com",
        verified: true,
        service: "youtube-music",
      },
    ]);
    expect(contactEmailVerificationLabel(options[0]!)).toBe("Verified");
  });

  it("offers the first linked address as the required default", () => {
    const identities = [
      { service: "spotify" as const, email: null, emailVerified: false },
      {
        service: "apple-music" as const,
        email: "ada@apple.test",
        emailVerified: true,
      },
      {
        service: "youtube-music" as const,
        email: "ada@google.test",
        emailVerified: true,
      },
    ];

    expect(defaultContactEmailOption(identities)).toEqual({
      email: "ada@apple.test",
      verified: true,
      service: "apple-music",
    });
  });

  it("has no default when no linked account supplied an address", () => {
    expect(
      defaultContactEmailOption([
        { service: "lastfm", email: null, emailVerified: false },
        { service: "spotify", email: "  ", emailVerified: false },
      ]),
    ).toBeNull();
  });

  it("labels an unverified address plainly", () => {
    expect(
      contactEmailVerificationLabel({
        email: "oscar@example.com",
        verified: false,
        service: "spotify",
      }),
    ).toBe("Not verified");
  });
});

describe("togglePublicPeriod", () => {
  it("keeps the periods in canonical order whatever order they were picked", () => {
    expect(togglePublicPeriod(["all"], "30d", true)).toEqual(["30d", "all"]);
    expect(togglePublicPeriod(["1y", "30d"], "6m", true)).toEqual([
      "30d",
      "6m",
      "1y",
    ]);
  });

  it("removes a period and ignores duplicates", () => {
    expect(togglePublicPeriod(["30d", "6m"], "30d", false)).toEqual(["6m"]);
    expect(togglePublicPeriod(["30d"], "30d", true)).toEqual(["30d"]);
  });

  it("never returns an empty list", () => {
    expect(togglePublicPeriod(["1y"], "1y", false)).toEqual(["1y"]);
  });
});
