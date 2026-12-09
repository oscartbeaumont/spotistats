import { describe, expect, it } from "vitest";

import { serializePublicProfile } from "./profilePage";

const view = {
  username: "dana_plays",
  displayName: "Dana Lopez",
  avatarUrl: null,
  period: "30d" as const,
  periods: ["30d"] as const,
  totals: {
    listens: 1734,
    listeningMs: 302_040_258,
    artists: 96,
    streak: { current: 30, longest: 30 },
  },
  topArtists: null,
  topTracks: null,
  summaries: [],
  summaryVersion: "abc.1",
  updatedAt: 1,
};

describe("serializePublicProfile", () => {
  it("writes nothing for a page that is not a profile", () => {
    expect(serializePublicProfile(null)).toBe("");
  });

  it("writes the view itself, so the browser decodes the same shape", () => {
    const parsed: unknown = JSON.parse(serializePublicProfile({ view }));

    expect(parsed).toEqual(view);
  });

  it("writes a miss as null rather than an empty script", () => {
    expect(serializePublicProfile({ view: null })).toBe("null");
  });

  it("cannot close the script element from a display name", () => {
    const serialized = serializePublicProfile({
      view: { ...view, displayName: "</script><script>alert(1)</script>" },
    });

    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain(String.raw`\u003c/script>`);
    expect(JSON.parse(serialized).displayName).toContain("</script>");
  });

  it("escapes the HTML line separators", () => {
    const serialized = serializePublicProfile({
      view: { ...view, displayName: "a\u2028b\u2029c" },
    });

    expect(serialized).toContain(String.raw`\u2028`);
    expect(serialized).toContain(String.raw`\u2029`);
  });
});
