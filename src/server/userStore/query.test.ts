import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HistoryPlay, TrackRef } from "../services/model";
import { ingestPlays } from "./ingest";
import {
  counts,
  exportPlays,
  readMeta,
  recent,
  setTimezone,
  storedTrackLinks,
} from "./query";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const start = Date.UTC(2026, 0, 1, 12, 0, 0);

const track: TrackRef = {
  service: "spotify",
  id: "sp-1",
  title: "Midnight City",
  artists: ["M83", "Guest"],
  album: "Hurry Up, We're Dreaming",
  durationMs: 180_000,
  isrc: "USRC17607839",
  imageUrl: "https://example.test/cover.jpg",
  url: "https://open.spotify.com/track/sp-1",
};

const play = (sourcePlayId: string, playedAtMs: number): HistoryPlay => ({
  track,
  playedAtMs,
  precision: "exact",
  sourcePlayId,
});

const seed = (): void => {
  ingestPlays(store.sql, {
    source: "spotify",
    plays: [
      play("sp-1", start + 180_000),
      play("sp-2", start + 3 * 60 * 60_000 + 180_000),
      play("sp-3", start + 6 * 60 * 60_000 + 180_000),
    ],
  });
};

describe("exportPlays", () => {
  it("pages canonical plays with a resumable cursor", () => {
    seed();

    const first = exportPlays(store.sql, null, 2);

    expect(first.rows).toHaveLength(2);
    expect(first.nextCursor).toBe(2);
    expect(first.rows[0]).toMatchObject({
      source: "spotify",
      sourcePlayId: "sp-1",
      playedAtMs: start,
      track: {
        service: "spotify",
        id: "sp-1",
        title: "Midnight City",
        artists: ["M83", "Guest"],
        album: "Hurry Up, We're Dreaming",
        durationMs: 180_000,
        isrc: "USRC17607839",
        url: "https://open.spotify.com/track/sp-1",
      },
    });

    const second = exportPlays(store.sql, first.nextCursor, 2);

    expect(second.rows.map((row) => row.sourcePlayId)).toEqual(["sp-3"]);
    expect(second.nextCursor).toBeNull();
  });

  it("leaves duplicate reports out of the export", () => {
    seed();
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        {
          track: { ...track, service: "lastfm", id: "lf-1", isrc: undefined },
          playedAtMs: start + 10_000,
          precision: "exact",
          sourcePlayId: "lf-1",
        },
      ],
    });

    const rows = exportPlays(store.sql, null, 100).rows;

    expect(rows).toHaveLength(3);
    // The Spotify report keeps the Spotify id even though the track also has
    // a Last.fm mapping from the dedupe.
    expect(rows[0]?.track).toMatchObject({ service: "spotify", id: "sp-1" });
  });
});

describe("storedTrackLinks", () => {
  it("returns the canonical ISRC and every provider ref for a track", () => {
    seed();

    ingestPlays(store.sql, {
      source: "apple-music",
      plays: [
        {
          track: {
            ...track,
            service: "apple-music",
            id: "am-1",
            url: "https://music.apple.com/song/am-1",
          },
          playedAtMs: start + 10 * 24 * 60 * 60_000,
          precision: "exact",
          sourcePlayId: "am-1",
        },
      ],
    });
    ingestPlays(store.sql, {
      source: "youtube-music",
      plays: [
        {
          track: {
            ...track,
            service: "youtube-music",
            id: "yt-1",
            isrc: undefined,
            url: "https://music.youtube.com/watch?v=yt-1",
          },
          playedAtMs: start + 20 * 24 * 60 * 60_000,
          precision: "exact",
          sourcePlayId: "yt-1",
        },
      ],
    });

    expect(storedTrackLinks(store.sql, "youtube-music", "yt-1")).toEqual({
      isrc: "USRC17607839",
      refs: [
        {
          service: "apple-music",
          id: "am-1",
          url: "https://music.apple.com/song/am-1",
        },
        {
          service: "spotify",
          id: "sp-1",
          url: "https://open.spotify.com/track/sp-1",
        },
        {
          service: "youtube-music",
          id: "yt-1",
          url: "https://music.youtube.com/watch?v=yt-1",
        },
      ],
    });
  });

  it("returns null for a source the store has never seen", () => {
    expect(storedTrackLinks(store.sql, "spotify", "unknown")).toBeNull();
  });
});

describe("counts", () => {
  it("separates stored rows from canonical listens and groups by source", () => {
    seed();
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        {
          track: { ...track, service: "lastfm", id: "lf-1", isrc: undefined },
          playedAtMs: start + 10_000,
          precision: "exact",
          sourcePlayId: "lf-1",
        },
      ],
    });

    expect(counts(store.sql)).toEqual({
      plays: 4,
      canonicalPlays: 3,
      listeningMs: 540_000,
      tracks: 1,
      firstPlayedAtMs: start,
      lastPlayedAtMs: start + 6 * 60 * 60_000,
      bySource: [
        // The Last.fm row is a duplicate report, so it contributes no time.
        { source: "lastfm", plays: 1, listeningMs: 0 },
        { source: "spotify", plays: 3, listeningMs: 540_000 },
      ],
    });
  });
});

describe("recent", () => {
  it("returns the newest canonical plays first, limited", () => {
    seed();

    expect(recent(store.sql, 2)).toEqual([
      expect.objectContaining({
        playedAtMs: start + 6 * 60 * 60_000,
        source: "spotify",
        title: "Midnight City",
        artists: ["M83", "Guest"],
      }),
      expect.objectContaining({ playedAtMs: start + 3 * 60 * 60_000 }),
    ]);
  });
});

describe("timezone", () => {
  it("stores the account's IANA zone", () => {
    setTimezone(store.sql, "America/New_York");
    expect(readMeta(store.sql, "timezone")).toBe("America/New_York");

    setTimezone(store.sql, "Europe/London");
    expect(readMeta(store.sql, "timezone")).toBe("Europe/London");
  });
});
