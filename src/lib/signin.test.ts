import { describe, expect, it } from "vitest";

import {
  lastServiceKey,
  lastUsedService,
  orderEnabledServices,
  readLastUsedService,
  rememberLastUsedService,
  signInNotice,
} from "./signin";

const storageWith = (value: string | null) => ({
  getItem: (key: string) => (key === lastServiceKey ? value : null),
});

const recordingStorage = () => {
  const values = new Map<string, string>();

  return {
    values,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
};

describe("orderEnabledServices", () => {
  it("keeps the canonical provider order without a remembered service", () => {
    expect(
      orderEnabledServices(["lastfm", "spotify", "apple-music"], null),
    ).toEqual(["spotify", "apple-music", "lastfm"]);
  });

  it("moves the remembered service first", () => {
    expect(
      orderEnabledServices(["spotify", "apple-music", "lastfm"], "lastfm"),
    ).toEqual(["lastfm", "spotify", "apple-music"]);
  });

  it("ignores a remembered service that is not enabled", () => {
    expect(orderEnabledServices(["spotify", "apple-music"], "lastfm")).toEqual([
      "spotify",
      "apple-music",
    ]);
  });

  it("has nothing to order when every service is off", () => {
    expect(orderEnabledServices([], "spotify")).toEqual([]);
    expect(lastUsedService([], "spotify")).toBeNull();
  });

  it("names the button that gets the last-used chip", () => {
    expect(lastUsedService(["apple-music", "spotify"], null)).toBe("spotify");
    expect(lastUsedService(["spotify", "apple-music"], "apple-music")).toBe(
      "apple-music",
    );
  });
});

describe("readLastUsedService", () => {
  it("returns a known service", () => {
    expect(readLastUsedService(storageWith("lastfm"))).toBe("lastfm");
  });

  it("ignores an empty, unknown or missing value", () => {
    expect(readLastUsedService(storageWith(null))).toBeNull();
    expect(readLastUsedService(storageWith("tidal"))).toBeNull();
    expect(readLastUsedService(undefined)).toBeNull();
  });

  it("treats blocked storage as no preference", () => {
    expect(
      readLastUsedService({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBeNull();
  });
});

describe("rememberLastUsedService", () => {
  it("writes the service under the shared key", () => {
    const storage = recordingStorage();

    rememberLastUsedService(storage, "youtube-music");

    expect(storage.values.get(lastServiceKey)).toBe("youtube-music");
  });

  it("does not throw when storage is blocked", () => {
    expect(() =>
      rememberLastUsedService(
        {
          setItem: () => {
            throw new Error("blocked");
          },
        },
        "spotify",
      ),
    ).not.toThrow();
  });
});

describe("signInNotice", () => {
  it("has nothing to say without a code", () => {
    expect(signInNotice(null)).toBeNull();
    expect(signInNotice(undefined)).toBeNull();
    expect(signInNotice("")).toBeNull();
  });

  it("explains a cancelled sign-in", () => {
    expect(signInNotice("access_denied", "spotify")).toEqual({
      tone: "danger",
      title: "You cancelled the sign-in.",
      description: "Nothing changed. Pick a service whenever you are ready.",
    });
  });

  it("names the provider in the design's expired-request copy", () => {
    expect(signInNotice("expired", "spotify")).toEqual({
      tone: "danger",
      title: "Spotify did not finish signing you in.",
      description:
        "The request expired before it came back. Nothing changed — try again.",
    });
  });

  it("falls back to neutral wording when the provider is unknown", () => {
    expect(signInNotice("missing_code", null)?.title).toBe(
      "The service did not finish signing you in.",
    );
  });

  it("shows the relogin code as the butter notice, not a failure", () => {
    expect(signInNotice("relogin", "spotify")).toEqual({
      tone: "warn",
      title: "Your Spotify connection expired",
      description:
        "Sign in again to keep syncing. Your history is safe until you do.",
    });
    expect(signInNotice("relogin", null)?.title).toBe("Your connection expired");
  });

  it("keeps the wording for every other documented code", () => {
    for (const code of [
      "state_mismatch",
      "token_expired",
      "scope_missing",
      "unavailable",
      "service_unavailable",
      "rejected",
      "signin_required",
      "not_connected",
      "account_mismatch",
    ]) {
      const notice = signInNotice(code, "lastfm");

      expect(notice, code).not.toBeNull();
      expect(notice?.title.length, code).toBeGreaterThan(0);
      expect(notice?.description.length, code).toBeGreaterThan(0);
    }
  });

  it("explains an unknown code without leaking it", () => {
    const notice = signInNotice("something-new", "spotify");

    expect(notice?.title).toBe("Something went wrong on our side.");
    expect(notice?.description).not.toContain("something-new");
  });
});
