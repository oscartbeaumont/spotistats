import { describe, expect, it } from "vitest";

import type { SessionResponse } from "~/api";

import {
  clearLegacySession,
  clearReloginNotice,
  readReloginNotice,
  reloginNoticeKey,
  serializeSession,
} from "./session";

/** The smallest storage the cleanup helpers touch. */
const storageOf = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));

  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
};

const capabilities = {
  signIn: true,
  history: { api: "exact", backfill: false, fileImport: true },
  nowPlaying: true,
  topLists: "full",
  library: {
    playlists: "readwrite",
    likedTracks: "readwrite",
    savedAlbums: "readwrite",
    followedArtists: "readwrite",
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
} as const;

const service = { enabled: true, capabilities };

const snapshot: SessionResponse = {
  account: {
    id: "acc_1",
    displayName: "Dana </script> Lopez",
    avatarUrl: null,
    timezone: "Europe/London",
    createdAt: 1,
    updatedAt: 2,
  },
  identities: [],
  flags: {
    services: {
      spotify: service,
      "apple-music": service,
      "youtube-music": service,
      lastfm: service,
      soundcloud: service,
    },
    features: {
      "feature-transfers": false,
      "feature-public-profiles": false,
      "feature-file-imports": true,
    },
  },
};

describe("serializeSession", () => {
  it("round-trips the snapshot as JSON", () => {
    expect(JSON.parse(serializeSession(snapshot))).toEqual(snapshot);
  });

  it("cannot close the script element", () => {
    const text = serializeSession(snapshot);

    expect(text).not.toContain("</script>");
    expect(text).toContain(String.raw`\u003c/script>`);
  });

  it("escapes the line separators JSON.parse accepts", () => {
    const text = serializeSession({
      ...snapshot,
      account: { ...snapshot.account, displayName: "a\u2028b\u2029c" },
    });

    expect(text).not.toContain("\u2028");
    expect(text).not.toContain("\u2029");
    expect(text).toContain(String.raw`\u2028`);
  });
});

describe("clearLegacySession", () => {
  it("removes the old token and leaves a notice", () => {
    const local = storageOf({ auth: "{\"status\":\"authenticated\"}", theme: "light" });
    const session = storageOf();

    expect(clearLegacySession(local, session)).toBe(true);
    expect(local.values.has("auth")).toBe(false);
    expect(local.getItem("theme")).toBe("light");
    expect(session.getItem(reloginNoticeKey)).toBe("1");
  });

  it("does nothing when there was no legacy session", () => {
    const local = storageOf();
    const session = storageOf();

    expect(clearLegacySession(local, session)).toBe(false);
    expect(session.values.size).toBe(0);
  });

  it("survives blocked storage", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };

    expect(clearLegacySession(blocked, blocked)).toBe(false);
  });
});

describe("relogin notice", () => {
  it("is read and cleared", () => {
    const session = storageOf({ [reloginNoticeKey]: "1" });

    expect(readReloginNotice(session)).toBe(true);
    clearReloginNotice(session);
    expect(readReloginNotice(session)).toBe(false);
  });

  it("is absent when storage is blocked or missing", () => {
    expect(readReloginNotice(undefined)).toBe(false);
    expect(
      readReloginNotice({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe(false);
  });
});
