import { describe, expect, it } from "vitest";

import {
  beginLoginAttempt,
  clearLoginAttempt,
  lastServiceKey,
  lastUsedService,
  loginAttemptKey,
  loginAttemptLifetimeMs,
  orderEnabledServices,
  readLastUsedService,
  rememberLastUsedService,
  signInNotice,
  takeLoginAttempt,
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

const attemptStorage = () => {
  const values = new Map<string, string>();

  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
};

describe("login attempts", () => {
  it("consumes a valid attempt once", () => {
    const storage = attemptStorage();
    const now = 1_000_000;

    beginLoginAttempt(storage, now);

    expect(takeLoginAttempt(storage, now + 5_000)).toBe(true);
    expect(storage.values.has(loginAttemptKey)).toBe(false);
    expect(takeLoginAttempt(storage, now + 5_000)).toBe(false);
  });

  it("ignores an attempt older than the OAuth state lifetime", () => {
    const storage = attemptStorage();
    const now = 1_000_000;

    beginLoginAttempt(storage, now);

    expect(takeLoginAttempt(storage, now + loginAttemptLifetimeMs + 1)).toBe(
      false,
    );
    expect(storage.values.has(loginAttemptKey)).toBe(false);
  });

  it("ignores a missing, future or malformed marker", () => {
    const storage = attemptStorage();

    expect(takeLoginAttempt(storage, 1_000_000)).toBe(false);

    beginLoginAttempt(storage, 1_000_000);
    expect(takeLoginAttempt(storage, 999_000)).toBe(false);

    storage.setItem(loginAttemptKey, "not-a-number");
    expect(takeLoginAttempt(storage, 1_000_000)).toBe(false);
  });

  it("overwrites an earlier attempt and clears on failure", () => {
    const storage = attemptStorage();
    const now = 1_000_000;

    beginLoginAttempt(storage, now);
    beginLoginAttempt(storage, now + 1_000);
    clearLoginAttempt(storage);

    expect(takeLoginAttempt(storage, now + 2_000)).toBe(false);
  });

  it("treats blocked or missing storage as no attempt", () => {
    expect(takeLoginAttempt(undefined, 1_000_000)).toBe(false);

    expect(() =>
      beginLoginAttempt(
        {
          getItem: () => null,
          setItem: () => {
            throw new Error("blocked");
          },
          removeItem: () => {},
        },
        1_000_000,
      ),
    ).not.toThrow();

    expect(() =>
      clearLoginAttempt({
        removeItem: () => {
          throw new Error("blocked");
        },
      }),
    ).not.toThrow();

    expect(
      takeLoginAttempt(
        {
          getItem: () => {
            throw new Error("blocked");
          },
          setItem: () => {},
          removeItem: () => {},
        },
        1_000_000,
      ),
    ).toBe(false);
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
        "The sign-in request expired or was already used. Nothing changed — try again.",
    });
  });

  it("explains an incomplete provider response separately", () => {
    expect(signInNotice("missing_code", null)).toEqual({
      tone: "danger",
      title: "The service did not finish signing you in.",
      description: "The response came back incomplete. Nothing changed — try again.",
    });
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
