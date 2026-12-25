import { describe, expect, it } from "vitest";

import {
  archiveCounts,
  archiveFilename,
  parseArchive,
  parseArchiveText,
  type Archive,
} from "./archive";

const track = (id: string) => ({
  service: "spotify" as const,
  id,
  title: `Track ${id}`,
  artists: ["The Artist"],
  album: "The Album",
  durationMs: 180_000,
  isrc: null,
  imageUrl: null,
  url: null,
});

const valid = (overrides: Partial<Archive> = {}): Archive => ({
  format: "everyplay-archive",
  version: 1,
  createdAt: "2026-08-01T10:00:00.000Z",
  source: { service: "spotify", displayName: "Oscar" },
  playlists: [
    {
      id: "p1",
      name: "Chill",
      description: "Slow ones",
      public: false,
      collaborative: false,
      tracks: [{ ...track("a"), addedAt: "2026-01-01T00:00:00.000Z" }],
    },
  ],
  likedTracks: [track("b")],
  savedAlbums: [
    { service: "spotify", id: "album-1", title: "An Album", artists: ["The Artist"] },
  ],
  followedArtists: [{ service: "spotify", id: "artist-1", name: "The Artist" }],
  history: [
    {
      track: track("c"),
      playedAt: "2026-07-31T20:00:00.000Z",
      msPlayed: 180_000,
      source: "spotify",
    },
  ],
  ...overrides,
});

describe("the archive schema", () => {
  it("accepts a v1 document and counts each category", () => {
    const parsed = parseArchive(valid());

    expect(parsed.kind).toBe("ok");

    if (parsed.kind !== "ok") return;

    expect(archiveCounts(parsed.archive)).toEqual({
      playlists: 1,
      likedTracks: 1,
      savedAlbums: 1,
      followedArtists: 1,
      history: 1,
    });
  });

  it("still accepts an archive exported before the rename", () => {
    const parsed = parseArchive(valid({ format: "spotistats-archive" }));

    expect(parsed.kind).toBe("ok");
  });

  it("rejects something that is not an archive", () => {
    for (const value of [null, [], "text", 42, {}]) {
      const parsed = parseArchive(value);

      expect(parsed).toEqual({
        kind: "invalid",
        reason: "This file is not an Everyplay archive.",
      });
    }
  });

  it("says when a backup came from a newer build", () => {
    const parsed = parseArchive({ ...valid(), version: 2 });

    expect(parsed.kind).toBe("invalid");

    if (parsed.kind !== "invalid") return;

    expect(parsed.reason).toContain("newer version");
    expect(parsed.reason).toContain("v2");
  });

  it("refuses a version it cannot restore", () => {
    const parsed = parseArchive({ ...valid(), version: 0 });

    expect(parsed.kind).toBe("invalid");

    if (parsed.kind !== "invalid") return;

    expect(parsed.reason).toContain("version 1");
  });

  it("explains a missing category instead of restoring an empty library", () => {
    const { playlists: _playlists, ...withoutPlaylists } = valid();
    const parsed = parseArchive(withoutPlaylists);

    expect(parsed.kind).toBe("invalid");

    if (parsed.kind !== "invalid") return;

    expect(parsed.reason).toContain("not valid");
    expect(parsed.reason.toLowerCase()).toContain("playlists");
  });

  it("rejects malformed JSON with the same wording as a wrong format", () => {
    expect(parseArchiveText("{ not json")).toEqual({
      kind: "invalid",
      reason: "This file is not an Everyplay archive.",
    });
  });

  it("names the download after the service and the backup day", () => {
    expect(archiveFilename("spotify", "2026-08-01T10:00:00.000Z")).toBe(
      "everyplay-spotify-2026-08-01.json.gz",
    );
    expect(archiveFilename("apple-music", "not a date")).toMatch(
      /^everyplay-apple-music-\d{4}-\d{2}-\d{2}\.json\.gz$/,
    );
  });
});
