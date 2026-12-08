import { describe, expect, it } from "vitest";

import type { MergePreview } from "~/api";

import {
  mergeAccountFootnote,
  mergeAccountStats,
  mergeCount,
  mergeExplanations,
  mergeFailureReason,
  mergeInitials,
  mergeMemberSince,
  mergeOfferFailure,
  serviceList,
} from "./merge";

const now = Date.UTC(2026, 11, 8, 12);

const preview: MergePreview = {
  survivor: {
    id: "account-1",
    displayName: "Dana Lopez",
    avatarUrl: null,
    username: "danalopez",
    createdAt: Date.UTC(2024, 2, 14, 12),
    plays: 12_408,
    tracks: 900,
    services: ["spotify", "lastfm"],
  },
  merged: {
    id: "account-2",
    displayName: "dana.l",
    avatarUrl: null,
    username: "dana-l",
    createdAt: now,
    plays: 3_160,
    tracks: 400,
    services: ["apple-music"],
  },
};

describe("mergeCount", () => {
  it("groups thousands like the design", () => {
    expect(mergeCount(12_408)).toBe("12,408");
  });

  it("never prints a negative count", () => {
    expect(mergeCount(-4)).toBe("0");
  });
});

describe("mergeMemberSince", () => {
  it("says Today for an account created today", () => {
    expect(mergeMemberSince(now, now)).toBe("Today");
  });

  it("names the month and year for an older account", () => {
    expect(mergeMemberSince(preview.survivor.createdAt, now)).toBe("Mar 2024");
  });
});

describe("mergeInitials", () => {
  it("takes one letter from each word", () => {
    expect(mergeInitials("Dana Lopez")).toBe("DL");
  });

  it("treats a dot or hyphen as a word break", () => {
    expect(mergeInitials("dana.l")).toBe("DL");
    expect(mergeInitials("dana-l")).toBe("DL");
  });

  it("returns one letter for one name", () => {
    expect(mergeInitials("dana")).toBe("D");
  });
});

describe("serviceList", () => {
  it("joins two services with and", () => {
    expect(serviceList(["spotify", "lastfm"])).toBe("Spotify and Last.fm");
  });

  it("uses commas for three", () => {
    expect(serviceList(["spotify", "lastfm", "apple-music"])).toBe(
      "Spotify, Last.fm and Apple Music",
    );
  });

  it("is empty for no services", () => {
    expect(serviceList([])).toBe("");
  });
});

describe("mergeAccountFootnote", () => {
  it("explains the surviving account", () => {
    expect(mergeAccountFootnote("survivor", ["spotify"])).toBe(
      "This is the account you signed up with. Everything merges into it.",
    );
  });

  it("names the connections that move", () => {
    expect(mergeAccountFootnote("merged", ["apple-music"])).toBe(
      "Its plays and Apple Music connection move across. This account is closed afterwards.",
    );
  });

  it("pluralises several connections", () => {
    expect(mergeAccountFootnote("merged", ["spotify", "lastfm"])).toContain(
      "Spotify and Last.fm connections move across",
    );
  });

  it("still explains an account with no connections", () => {
    expect(mergeAccountFootnote("merged", [])).toBe(
      "Its plays move across. This account is closed afterwards.",
    );
  });
});

describe("mergeExplanations", () => {
  it("summarises the two histories and names the kept account", () => {
    const [history, connections, closing] = mergeExplanations(preview);

    expect(history?.body).toBe(
      "12,408 + 3,160 plays, duplicates removed by track and time.",
    );
    expect(connections?.body).toBe(
      "Apple Music joins Spotify and Last.fm on the account you keep.",
    );
    expect(closing?.body).toBe(
      "Signing in with Apple Music afterwards lands on this account. Nothing is deleted.",
    );
  });

  it("always has three items", () => {
    expect(mergeExplanations(preview)).toHaveLength(3);
  });

  it("still explains a merge when the other account has no connections", () => {
    const withoutServices: MergePreview = {
      ...preview,
      merged: { ...preview.merged, services: [] },
    };
    const closing = mergeExplanations(withoutServices).at(-1);

    expect(closing?.body).toBe(
      "The other account is closed afterwards. Nothing is deleted.",
    );
  });
});

describe("mergeAccountStats", () => {
  it("labels plays, tracks and the join date", () => {
    expect(mergeAccountStats(preview.survivor)).toEqual([
      { label: "plays", value: "12,408" },
      { label: "tracks", value: "900" },
      { label: "member since", value: "Mar 2024" },
    ]);
  });
});

describe("mergeFailureReason", () => {
  it("reads the offer's own reason", () => {
    expect(
      mergeFailureReason({ _tag: "MergeOfferRejected", reason: "expired" }),
    ).toBe("expired");
    expect(
      mergeFailureReason({ _tag: "MergeOfferRejected", reason: "same-account" }),
    ).toBe("same-account");
  });

  it("maps the HTTP errors the client decodes", () => {
    expect(mergeFailureReason({ _tag: "Forbidden" })).toBe("forbidden");
    expect(mergeFailureReason({ _tag: "NotFound" })).toBe("not-found");
  });

  it("treats anything else as unknown", () => {
    expect(mergeFailureReason(new Error("offline"))).toBe("unknown");
  });
});

describe("mergeOfferFailure", () => {
  it("tells an expired link to start again", () => {
    expect(mergeOfferFailure("expired").title).toBe(
      "This merge link has expired.",
    );
  });

  it("has copy for every reason", () => {
    for (const reason of [
      "invalid",
      "expired",
      "same-account",
      "forbidden",
      "not-found",
      "unknown",
    ] as const) {
      const copy = mergeOfferFailure(reason);

      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.description.length).toBeGreaterThan(0);
    }
  });
});
