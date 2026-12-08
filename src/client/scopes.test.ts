import { describe, expect, it } from "vitest";

import {
  ensureWriteScopes,
  grantedScopes,
  missingWriteScopes,
  scopeUpgradeHref,
  writeScopeStatus,
  writeScopes,
} from "./scopes";

const spotifyIdentity = {
  service: "spotify" as const,
  scopes: writeScopes.spotify.join(" "),
};

const readOnlySpotify = {
  service: "spotify" as const,
  scopes: "user-read-email user-read-private playlist-read-private",
};

describe("missingWriteScopes", () => {
  it("reports every write scope when only read access was granted", () => {
    expect(missingWriteScopes("spotify", readOnlySpotify.scopes)).toEqual(
      writeScopes.spotify,
    );
  });

  it("is empty when the full set is present", () => {
    expect(missingWriteScopes("spotify", spotifyIdentity.scopes)).toEqual([]);
  });

  it("needs one YouTube scope, not its read scopes", () => {
    expect(
      missingWriteScopes(
        "youtube-music",
        "openid email https://www.googleapis.com/auth/youtube",
      ),
    ).toEqual([]);
  });

  it("treats Apple Music and SoundCloud as writable once connected", () => {
    expect(missingWriteScopes("apple-music", "name email")).toEqual([]);
    expect(missingWriteScopes("soundcloud", "")).toEqual([]);
  });

  it("splits a scope string on runs of spaces", () => {
    expect([...grantedScopes(" read  write ")]).toEqual(["read", "write"]);
  });
});

describe("writeScopeStatus", () => {
  it("needs a connection before scopes matter", () => {
    expect(writeScopeStatus("spotify", undefined)).toBe("missing");
  });

  it("ignores an identity for another service", () => {
    expect(
      writeScopeStatus("spotify", { service: "lastfm", scopes: "read write" }),
    ).toBe("missing");
  });

  it("asks for the upgrade when a write scope is absent", () => {
    expect(writeScopeStatus("spotify", readOnlySpotify)).toBe("upgrade");
  });

  it("is ready once the write scopes are granted", () => {
    expect(writeScopeStatus("spotify", spotifyIdentity)).toBe("ready");
  });
});

describe("scopeUpgradeHref", () => {
  it("asks for write access and returns to the page", () => {
    expect(scopeUpgradeHref("lastfm", "/library/transfer", "Europe/London")).toBe(
      "/api/auth/lastfm/start?intent=scopes&access=write&return=%2Flibrary%2Ftransfer&tz=Europe%2FLondon",
    );
  });

  it("refuses an absolute return path", () => {
    expect(scopeUpgradeHref("spotify", "https://example.com", "UTC")).toContain(
      "return=%2F&",
    );
    expect(scopeUpgradeHref("spotify", "//evil.example", "UTC")).toContain(
      "return=%2F&",
    );
  });
});

describe("ensureWriteScopes", () => {
  it("carries on when the identity may write", () => {
    const navigations: string[] = [];

    expect(
      ensureWriteScopes("spotify", "/library", {
        identities: [spotifyIdentity],
        navigate: (href) => navigations.push(href),
      }),
    ).toBe("ready");
    expect(navigations).toEqual([]);
  });

  it("asks for the connection when the service is not linked", () => {
    const navigations: string[] = [];

    expect(
      ensureWriteScopes("lastfm", "/library", {
        identities: [],
        navigate: (href) => navigations.push(href),
      }),
    ).toBe("missing");
    expect(navigations).toEqual([]);
  });

  it("navigates through the write consent when scopes are missing", () => {
    const navigations: string[] = [];

    expect(
      ensureWriteScopes("spotify", "/library/transfer", {
        identities: [readOnlySpotify],
        navigate: (href) => navigations.push(href),
        timezone: "UTC",
      }),
    ).toBe("redirecting");
    expect(navigations).toEqual([
      "/api/auth/spotify/start?intent=scopes&access=write&return=%2Flibrary%2Ftransfer&tz=UTC",
    ]);
  });
});
