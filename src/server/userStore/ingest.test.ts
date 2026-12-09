import process from "node:process";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  HistoryPlay,
  PlayPrecision,
  TrackRef,
} from "../services/model";
import { deleteAllHistory, deleteSource } from "./delete";
import { ingestPlays } from "./ingest";
import { counts, markDeleted } from "./query";
import { asRows } from "./sql";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const start = Date.UTC(2026, 0, 1, 12, 0, 0);

const spotifyTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "spotify",
  id: "sp-1",
  title: "Midnight City",
  artists: ["M83"],
  durationMs: 180_000,
  ...overrides,
});

const lastfmTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "lastfm",
  id: "lf-1",
  title: "Midnight City",
  artists: ["M83"],
  ...overrides,
});

const spotifyArtistRef = (overrides: {
  readonly url?: string | null;
  readonly imageUrl?: string | null;
  readonly musicbrainzId?: string | null;
} = {}) => ({
  service: "spotify" as const,
  id: "artist-1",
  name: "M83",
  ...overrides,
});

const play = (
  sourcePlayId: string,
  playedAtMs: number,
  track: TrackRef = spotifyTrack(),
  precision: PlayPrecision = "exact",
): HistoryPlay => ({ track, playedAtMs, precision, sourcePlayId });

const count = (table: "plays" | "tracks" | "track_sources"): number =>
  Number(
    (
      store.database.prepare(`select count(*) as count from ${table}`).get() as {
        count: number;
      }
    ).count,
  );

interface ArtistSourceRow {
  name: string;
  service: string;
  externalId: string;
  url: string | null;
  imageUrl: string | null;
  musicbrainzId: string | null;
}

const artistSources = (): readonly ArtistSourceRow[] =>
  asRows<ArtistSourceRow>(
    store.database
      .prepare(
        "select name, service, external_id as externalId, url, image_url as imageUrl, musicbrainz_id as musicbrainzId from artist_sources order by service, external_id",
      )
      .all(),
  );

interface PlayRow {
  id: number;
  duplicateOf: number | null;
  playedAtMs: number;
  source: string;
}

const plays = (): readonly PlayRow[] =>
  asRows<PlayRow>(
    store.database
      .prepare(
        "select id, duplicate_of as duplicateOf, played_at_ms as playedAtMs, source from plays order by id",
      )
      .all(),
  );

describe("ingest", () => {
  it("stores a play with its track", () => {
    const result = ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    expect(result).toEqual({ inserted: 1, duplicates: 0, skipped: 0 });
    expect(count("plays")).toBe(1);
    expect(count("tracks")).toBe(1);
    expect(plays()[0]).toMatchObject({ source: "spotify", duplicateOf: null });
  });

  it("stores the artist refs a provider reports", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play(
          "sp-play-1",
          start + 180_000,
          spotifyTrack({
            artistRefs: [
              {
                service: "spotify",
                id: "artist-1",
                name: "M83",
                imageUrl: "https://i.scdn.co/image/a.jpg",
                url: "https://open.spotify.com/artist/artist-1",
              },
            ],
          }),
        ),
      ],
    });

    expect(artistSources()).toEqual([
      {
        name: "M83",
        service: "spotify",
        externalId: "artist-1",
        url: "https://open.spotify.com/artist/artist-1",
        imageUrl: "https://i.scdn.co/image/a.jpg",
        musicbrainzId: null,
      },
    ]);
  });

  it("enriches a track first seen without artist refs", () => {
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-play-1", start + 30_000, lastfmTrack())],
    });

    expect(artistSources()).toEqual([]);

    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play(
          "sp-play-1",
          start + 180_000,
          spotifyTrack({
            artistRefs: [
              {
                service: "spotify",
                id: "artist-1",
                name: "M83",
                url: "https://open.spotify.com/artist/artist-1",
              },
            ],
          }),
        ),
      ],
    });

    expect(artistSources()).toEqual([
      {
        name: "M83",
        service: "spotify",
        externalId: "artist-1",
        url: "https://open.spotify.com/artist/artist-1",
        imageUrl: null,
        musicbrainzId: null,
      },
    ]);
  });

  it("keeps the best value when the same artist is reported again", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play(
          "sp-play-1",
          start,
          spotifyTrack({ artistRefs: [spotifyArtistRef()] }),
        ),
      ],
    });
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play(
          "sp-play-2",
          start + 360_000,
          spotifyTrack({
            artistRefs: [
              spotifyArtistRef({
                url: "https://open.spotify.com/artist/artist-1",
                imageUrl: "https://i.scdn.co/image/a.jpg",
                musicbrainzId: "mbid-1",
              }),
            ],
          }),
        ),
      ],
    });

    expect(artistSources()[0]).toMatchObject({
      url: "https://open.spotify.com/artist/artist-1",
      imageUrl: "https://i.scdn.co/image/a.jpg",
      musicbrainzId: "mbid-1",
    });

    // A later report without those fields must not erase them.
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play(
          "sp-play-3",
          start + 720_000,
          spotifyTrack({ artistRefs: [spotifyArtistRef()] }),
        ),
      ],
    });

    expect(artistSources()[0]).toMatchObject({
      url: "https://open.spotify.com/artist/artist-1",
      imageUrl: "https://i.scdn.co/image/a.jpg",
      musicbrainzId: "mbid-1",
    });
  });

  it("normalises a Spotify end timestamp to the start of the track", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    expect(plays()[0]?.playedAtMs).toBe(start);
  });

  it("uses ms_played for the start of an extended-history play", () => {
    ingestPlays(store.sql, {
      source: "file:spotify-extended",
      plays: [
        {
          track: spotifyTrack(),
          playedAtMs: start + 200_000,
          msPlayed: 200_000,
          precision: "exact",
          sourcePlayId: "history-1",
        },
      ],
    });

    expect(plays()[0]?.playedAtMs).toBe(start);
  });

  it("dedupes Spotify's end time against Last.fm's start time", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    const result = ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-play-1", start + 30_000, lastfmTrack())],
    });

    expect(result).toEqual({ inserted: 0, duplicates: 1, skipped: 0 });
    expect(plays()).toEqual([
      expect.objectContaining({ id: 1, duplicateOf: null, source: "spotify" }),
      expect.objectContaining({ id: 2, duplicateOf: 1, source: "lastfm" }),
    ]);
    expect(count("tracks")).toBe(1);
  });

  it("does not merge a repeat listen through another source's canonical", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    const result = ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        play("lf-play-1", start + 30_000, lastfmTrack()),
        // A genuine repeat, inside the 300s window for a three-minute track.
        play("lf-play-2", start + 210_000, lastfmTrack()),
      ],
    });

    expect(result).toEqual({ inserted: 1, duplicates: 1, skipped: 0 });
    expect(plays()).toEqual([
      expect.objectContaining({ id: 1, duplicateOf: null, source: "spotify" }),
      expect.objectContaining({ id: 2, duplicateOf: 1, source: "lastfm" }),
      expect.objectContaining({ id: 3, duplicateOf: null, source: "lastfm" }),
    ]);
  });

  it("keeps repeated listens from the same source separate", () => {
    const result = ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play("sp-play-1", start + 180_000),
        play("sp-play-2", start + 360_000),
      ],
    });

    expect(result).toEqual({ inserted: 2, duplicates: 0, skipped: 0 });
    expect(plays().every((row) => row.duplicateOf === null)).toBe(true);
  });

  it("keeps a different listen from another source separate", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    const result = ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-play-1", start + 60 * 60_000, lastfmTrack())],
    });

    expect(result.inserted).toBe(1);
    expect(plays().every((row) => row.duplicateOf === null)).toBe(true);
  });

  it("promotes an exact play over an approximate canonical", () => {
    ingestPlays(store.sql, {
      source: "apple-music",
      plays: [
        play(
          "am-play-1",
          start,
          {
            service: "apple-music",
            id: "am-1",
            title: "Midnight City",
            artists: ["M83"],
          },
          "approx",
        ),
      ],
    });

    const result = ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 30_000 + 180_000)],
    });

    expect(result).toEqual({ inserted: 1, duplicates: 0, skipped: 0 });

    const rows = plays();

    expect(rows[0]).toMatchObject({ id: 1, duplicateOf: 2, source: "apple-music" });
    expect(rows[1]).toMatchObject({ id: 2, duplicateOf: null, source: "spotify" });
  });

  it("re-points earlier duplicates when an exact play wins", () => {
    ingestPlays(store.sql, {
      source: "apple-music",
      plays: [
        play("am-play-1", start, spotifyTrack({ service: "apple-music", id: "am-1" }), "approx"),
      ],
    });
    ingestPlays(store.sql, {
      source: "youtube-music",
      plays: [
        play(
          "yt-play-1",
          start + 5_000,
          spotifyTrack({ service: "youtube-music", id: "yt-1" }),
          "approx",
        ),
      ],
    });

    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 30_000 + 180_000)],
    });

    expect(plays()).toEqual([
      expect.objectContaining({ id: 1, duplicateOf: 3 }),
      expect.objectContaining({ id: 2, duplicateOf: 3 }),
      expect.objectContaining({ id: 3, duplicateOf: null }),
    ]);
  });

  it("keeps an approximate play as a duplicate of an exact one", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    const result = ingestPlays(store.sql, {
      source: "apple-music",
      plays: [
        play(
          "am-play-1",
          start + 10_000,
          spotifyTrack({ service: "apple-music", id: "am-1" }),
          "approx",
        ),
      ],
    });

    expect(result).toEqual({ inserted: 0, duplicates: 1, skipped: 0 });
    expect(plays()[1]).toMatchObject({ duplicateOf: 1 });
  });

  it("resolves the same record from another service by ISRC", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000, spotifyTrack({ isrc: "USRC17607839" }))],
    });

    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        play(
          "lf-play-1",
          start + 5_000,
          lastfmTrack({
            title: "Midnight City (Extended Mix)",
            isrc: "USRC17607839",
          }),
        ),
      ],
    });

    expect(count("tracks")).toBe(1);
    expect(count("track_sources")).toBe(2);
    expect(plays()[1]?.duplicateOf).toBe(1);
  });

  it("falls back to the normalised artist and title", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        play(
          "lf-play-1",
          start + 5_000,
          lastfmTrack({ title: "Midnight City", artists: ["M83 feat. Someone"] }),
        ),
      ],
    });

    expect(count("tracks")).toBe(1);
  });


  it("does not shift a start timestamp the caller already normalised", () => {
    // An account merge copies stored start times; running startOfPlay again
    // would move a three-minute Spotify play three minutes early.
    expect(
      ingestPlays(store.sql, {
        source: "spotify",
        timestamps: "start",
        plays: [play("sp-play-1", start)],
      }),
    ).toEqual({ inserted: 1, duplicates: 0, skipped: 0 });
    expect(
      ingestPlays(store.sql, {
        source: "file:spotify-extended",
        timestamps: "start",
        plays: [
          {
            track: spotifyTrack({
              id: "ext-1",
              title: "Outro",
              durationMs: 200_000,
            }),
            playedAtMs: start + 60_000,
            msPlayed: 200_000,
            precision: "exact",
            sourcePlayId: "history-1",
          },
        ],
      }),
    ).toEqual({ inserted: 1, duplicates: 0, skipped: 0 });

    expect(plays().map((row) => row.playedAtMs)).toEqual([
      start,
      start + 60_000,
    ]);
  });

  it("creates a new track when ISRCs prove the recordings differ", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        play("sp-play-1", start + 180_000, spotifyTrack({ isrc: "USRC17607839" })),
      ],
    });

    const result = ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        play("lf-play-1", start + 30_000, lastfmTrack({ isrc: "GBUM71021372" })),
      ],
    });

    // Same artist and title, different recording: merging them would hide one
    // track's listens inside the other.
    expect(result.inserted).toBe(1);
    expect(count("tracks")).toBe(2);
    expect(count("track_sources")).toBe(2);
  });

  it("creates a new track when known durations differ by more than 10s", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });

    const result = ingestPlays(store.sql, {
      source: "lastfm",
      plays: [
        play(
          "lf-play-1",
          start + 30_000,
          lastfmTrack({ durationMs: 240_000 }),
        ),
      ],
    });

    expect(result.inserted).toBe(1);
    expect(count("tracks")).toBe(2);
  });


  it("joins an alternate recording another ISRC-less source already created", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });
    // The 240s recording is distinct from the 180s one.
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-play-1", start + 30_000, lastfmTrack({ durationMs: 240_000 }))],
    });

    const result = ingestPlays(store.sql, {
      source: "apple-music",
      plays: [
        play(
          "am-play-1",
          start + 600_000,
          spotifyTrack({
            service: "apple-music",
            id: "am-1",
            durationMs: 240_000,
          }),
        ),
      ],
    });

    // Both 240s reports belong to one track; a third would fragment a release
    // across the services that cannot prove they match by ISRC.
    expect(result.inserted).toBe(1);
    expect(count("tracks")).toBe(2);
    expect(count("track_sources")).toBe(3);
  });
  it("matches alternate recordings of long names without a LIKE pattern", () => {
    // Durable Object SQLite rejects LIKE/GLOB patterns over 50 bytes, which
    // node:sqlite allows, so the test store refuses them outright the way
    // production would for a long artist and title.
    const strictSql: typeof store.sql = {
      exec: (query, ...params) => {
        if (/\b(like|glob)\b/i.test(query)) {
          throw new Error("LIKE or GLOB pattern too complex: SQLITE_ERROR");
        }
        return store.sql.exec(query, ...params);
      },
      transaction: (run) => store.sql.transaction(run),
    };
    const long = {
      title: "An Extraordinarily Long Song Title That Goes On And On (Extended Version)",
      artists: ["The Orchestra Of Remarkably Lengthy Band Names"],
    };

    ingestPlays(strictSql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000, spotifyTrack(long))],
    });
    ingestPlays(strictSql, {
      source: "lastfm",
      plays: [play("lf-play-1", start + 30_000, lastfmTrack({ ...long, durationMs: 240_000 }))],
    });
    const result = ingestPlays(strictSql, {
      source: "apple-music",
      plays: [
        play(
          "am-play-1",
          start + 600_000,
          spotifyTrack({ ...long, service: "apple-music", id: "am-1", durationMs: 240_000 }),
        ),
      ],
    });

    expect(result.inserted).toBe(1);
    expect(count("tracks")).toBe(2);
    expect(count("track_sources")).toBe(3);
  });
  it("refuses every write after the store has been deleted", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-play-1", start + 180_000)],
    });
    deleteAllHistory(store.sql);
    markDeleted(store.sql, start);

    expect(
      ingestPlays(store.sql, {
        source: "spotify",
        plays: [play("sp-play-2", start + 180_000)],
      }),
    ).toEqual({ inserted: 0, duplicates: 0, skipped: 1 });
    expect(deleteSource(store.sql, "spotify")).toEqual({ deleted: 0 });
    expect(count("plays")).toBe(0);
    expect(count("tracks")).toBe(0);
  });
  it("is idempotent for the same source play id", () => {
    const batch = {
      source: "spotify" as const,
      plays: [play("sp-play-1", start + 180_000)],
    };

    expect(ingestPlays(store.sql, batch)).toEqual({
      inserted: 1,
      duplicates: 0,
      skipped: 0,
    });
    expect(ingestPlays(store.sql, batch)).toEqual({
      inserted: 0,
      duplicates: 0,
      skipped: 1,
    });
    expect(count("plays")).toBe(1);
  });
});

const mergeTrackFor = (index: number) =>
  spotifyTrack({
    id: `merge-track-${index % 10_000}`,
    title: `Merge Track ${index % 10_000}`,
  });

describe("ingest performance", () => {
  const ci = process.env.CI !== undefined;

  it("ingests 5,000 plays in one call quickly", () => {
    // Fictional libraries repeat tracks, so cycle a few hundred rather than
    // measuring a single row's index scan.
    const plays = Array.from({ length: 5_000 }, (_unused, index) =>
      play(
        `sp-play-${index}`,
        start + index * 5 * 60_000,
        spotifyTrack({ id: `sp-${index % 500}`, title: `Track ${index % 500}` }),
      ),
    );

    const before = performance.now();
    const result = ingestPlays(store.sql, { source: "spotify", plays });
    const elapsed = performance.now() - before;

    expect(result.inserted).toBe(5_000);
    expect(elapsed).toBeLessThan(2_000);
  });

  it.skipIf(ci)(
    "benchmarks 70,000 plays",
    { timeout: 600_000 },
    () => {
      // Production is 1.3M plays over 197k tracks, so a few listens per track
      // is the shape that matters, not one track listened to 70,000 times.
      const plays = Array.from({ length: 70_000 }, (_unused, index) =>
        play(
          `bench-play-${index}`,
          start + index * 60_000,
          spotifyTrack({
            id: `bench-track-${index % 10_000}`,
            title: `Benchmark Track ${index % 10_000}`,
          }),
        ),
      );

      const before = performance.now();
      const result = ingestPlays(store.sql, { source: "spotify", plays });
      const elapsed = performance.now() - before;

      expect(result.inserted).toBe(70_000);
      expect(count("plays")).toBe(70_000);

      // The number is the report; the assertion only guards against a timeout.
      console.log(
        `UserStore ingested 70,000 plays in ${Math.round(elapsed)}ms`,
      );
      expect(elapsed).toBeLessThan(120_000);
    },
  );

  it.skipIf(ci)(
    "benchmarks a 70,000-play cross-source merge and source deletion",
    { timeout: 600_000 },
    () => {
      const perSource = 70_000;

      // Spotify reports when each track finished; Last.fm reports its start.
      // Pair every listen up so the whole batch exercises duplicate_of.
      const spotifyPlays = Array.from({ length: perSource }, (_unused, index) =>
        play(
          `sp-merge-${index}`,
          start + index * 60_000 + 180_000,
          mergeTrackFor(index),
        ),
      );
      const lastfmPlays = Array.from({ length: perSource }, (_unused, index) =>
        play(
          `lf-merge-${index}`,
          start + index * 60_000 + 5_000,
          {
            ...mergeTrackFor(index),
            service: "lastfm",
            id: `lf-merge-track-${index % 10_000}`,
          },
        ),
      );

      const spotifyBefore = performance.now();
      ingestPlays(store.sql, { source: "spotify", plays: spotifyPlays });
      const spotifyMs = performance.now() - spotifyBefore;

      // Every Last.fm play here dedupes onto its Spotify canonical.
      const mergeBefore = performance.now();
      const merged = ingestPlays(store.sql, { source: "lastfm", plays: lastfmPlays });
      const mergeMs = performance.now() - mergeBefore;

      expect(merged).toEqual({
        inserted: 0,
        duplicates: perSource,
        skipped: 0,
      });
      expect(count("plays")).toBe(perSource * 2);

      const deleteBefore = performance.now();
      const deleted = deleteSource(store.sql, "spotify");
      const deleteMs = performance.now() - deleteBefore;

      expect(deleted).toEqual({ deleted: perSource });
      expect(counts(store.sql).canonicalPlays).toBe(perSource);

      console.log(
        `UserStore merged 70,000 cross-source plays in ${Math.round(spotifyMs + mergeMs)}ms (Spotify ${Math.round(spotifyMs)}ms, Last.fm ${Math.round(mergeMs)}ms) and deleted the source in ${Math.round(deleteMs)}ms`,
      );
      expect(spotifyMs + mergeMs).toBeLessThan(120_000);
      expect(deleteMs).toBeLessThan(120_000);
    },
  );
});
