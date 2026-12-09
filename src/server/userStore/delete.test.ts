import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HistoryPlay, PlayPrecision, TrackRef } from "../services/model";
import { deleteAllHistory, deleteSource } from "./delete";
import { ingestPlays } from "./ingest";
import { counts, readMeta, recent, setTimezone } from "./query";
import { asRows } from "./sql";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const start = Date.UTC(2026, 0, 1, 12, 0, 0);

const track = (service: TrackRef["service"], id: string): TrackRef => ({
  service,
  id,
  title: "Midnight City",
  artists: ["M83"],
  durationMs: service === "spotify" ? 180_000 : undefined,
});

const play = (
  sourcePlayId: string,
  playedAtMs: number,
  service: TrackRef["service"],
  precision: PlayPrecision = "exact",
): HistoryPlay => ({
  track: track(service, `${service}-${sourcePlayId}`),
  playedAtMs,
  precision,
  sourcePlayId,
});

describe("deleteSource", () => {
  it("promotes the duplicate a deleted canonical play was shadowing", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-1", start + 30_000, "lastfm")],
    });

    expect(deleteSource(store.sql, "spotify")).toEqual({ deleted: 1 });

    expect(counts(store.sql)).toMatchObject({
      plays: 1,
      canonicalPlays: 1,
      tracks: 1,
    });
    expect(recent(store.sql, 5)).toEqual([
      expect.objectContaining({ source: "lastfm", playedAtMs: start + 30_000 }),
    ]);
  });

  it("promotes the earliest surviving duplicate", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-1", start + 20_000, "lastfm")],
    });
    ingestPlays(store.sql, {
      source: "apple-music",
      plays: [play("am-1", start + 10_000, "apple-music", "approx")],
    });

    expect(counts(store.sql).canonicalPlays).toBe(1);

    deleteSource(store.sql, "spotify");

    expect(counts(store.sql).canonicalPlays).toBe(1);
    expect(recent(store.sql, 5)[0]).toMatchObject({
      source: "apple-music",
      playedAtMs: start + 10_000,
    });

    const rows = asRows<{ duplicateOf: number | null }>(
      store.database
        .prepare("select duplicate_of as duplicateOf from plays order by id")
        .all(),
    );

    // The last.fm report is still a duplicate, now of the promoted apple row.
    expect(rows).toEqual([{ duplicateOf: 3 }, { duplicateOf: null }]);
  });

  it("only removes the requested source", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });
    ingestPlays(store.sql, {
      source: "lastfm",
      plays: [play("lf-1", start + 60 * 60_000, "lastfm")],
    });

    expect(deleteSource(store.sql, "spotify")).toEqual({ deleted: 1 });
    expect(counts(store.sql)).toMatchObject({ plays: 1, canonicalPlays: 1 });
    expect(recent(store.sql, 5)[0]?.source).toBe("lastfm");
  });

  it("deletes tracks no play refers to any more", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });

    expect(deleteSource(store.sql, "spotify")).toEqual({ deleted: 1 });

    expect(counts(store.sql)).toMatchObject({ plays: 0, tracks: 0 });
    expect(
      store.database.prepare("select count(*) as count from track_sources").get(),
    ).toEqual({ count: 0 });
    expect(
      store.database.prepare("select count(*) as count from track_artists").get(),
    ).toEqual({ count: 0 });
  });
});

describe("deleteAllHistory", () => {
  it("clears every play but keeps the store's metadata", () => {
    setTimezone(store.sql, "Europe/London");
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });

    deleteAllHistory(store.sql);

    expect(counts(store.sql)).toMatchObject({ plays: 0, tracks: 0 });
    expect(readMeta(store.sql, "timezone")).toBe("Europe/London");
  });

  it("clears stored artist refs", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [
        {
          track: {
            ...track("spotify", "sp-1"),
            artistRefs: [
              {
                service: "spotify",
                id: "artist-1",
                name: "M83",
                url: "https://open.spotify.com/artist/artist-1",
              },
            ],
          },
          playedAtMs: start + 180_000,
          precision: "exact",
          sourcePlayId: "sp-1",
        },
      ],
    });

    expect(
      store.database.prepare("select count(*) as count from artist_sources").get(),
    ).toEqual({ count: 1 });

    deleteAllHistory(store.sql);

    expect(
      store.database.prepare("select count(*) as count from artist_sources").get(),
    ).toEqual({ count: 0 });
  });
  it("leaves the store ready for new plays to arrive", () => {
    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-1", start + 180_000, "spotify")],
    });

    deleteAllHistory(store.sql);

    ingestPlays(store.sql, {
      source: "spotify",
      plays: [play("sp-2", start + 360_000, "spotify")],
      timestamps: "start",
    });

    expect(counts(store.sql)).toMatchObject({ plays: 1, canonicalPlays: 1 });
    expect(recent(store.sql, 5)[0]).toMatchObject({
      source: "spotify",
      playedAtMs: start + 360_000,
    });
  });
});
