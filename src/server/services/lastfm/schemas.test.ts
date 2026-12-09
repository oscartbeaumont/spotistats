import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  RecentTracksResponse,
  recentPage,
  trackId,
  trackRef,
  lovedPage,
  LovedTracksResponse,
} from "./schemas";

/**
 * The fixtures are shaped like Last.fm's JSON: field values in `"#text"`,
 * counts as strings, and one item sometimes arriving as an object rather than
 * an array.
 */
interface TrackOverrides {
  readonly artist?: { readonly "#text": string; readonly mbid?: string };
  readonly name?: string;
  readonly mbid?: string;
  readonly album?: { readonly "#text": string; readonly mbid?: string };
  readonly url?: string;
  readonly image?: ReadonlyArray<{
    readonly size: string;
    readonly "#text": string;
  }>;
  readonly duration?: string;
  readonly date?: { readonly uts: string; readonly "#text"?: string };
  readonly "@attr"?: { readonly nowplaying?: string };
}

const track = (overrides: TrackOverrides = {}) => ({
  artist: { "#text": "M83", mbid: "artist-mbid" },
  name: "Midnight City",
  mbid: "track-mbid",
  album: { "#text": "Hurry Up, We're Dreaming" },
  url: "https://www.last.fm/music/M83/_/Midnight+City",
  image: [
    { size: "small", "#text": "https://img.test/small.jpg" },
    { size: "extralarge", "#text": "https://img.test/extralarge.jpg" },
  ],
  duration: "243",
  date: { uts: "1700000000", "#text": "17 Nov 2023, 22:13" },
  ...overrides,
});

const recentResponse = (
  tracks: unknown,
  counts: { page?: string; totalPages?: string; total?: string } = {},
) => ({
  recenttracks: {
    track: tracks,
    "@attr": {
      page: counts.page ?? "1",
      perPage: "200",
      totalPages: counts.totalPages ?? "1",
      total:
        counts.total ?? String(Array.isArray(tracks) ? tracks.length : 1),
      user: "ada",
    },
  },
});

const decodeRecent = (body: unknown) =>
  Schema.decodeUnknownSync(RecentTracksResponse)(body);

const decodeLoved = (body: unknown) =>
  Schema.decodeUnknownSync(LovedTracksResponse)(body);

describe("mapping a scrobbles page", () => {
  it("maps a scrobble to the shared play shape", () => {
    const page = recentPage(decodeRecent(recentResponse([track()])));

    expect(page).toMatchObject({
      page: 1,
      totalPages: 1,
      total: 1,
      newestUts: 1_700_000_000,
    });
    expect(page.plays).toHaveLength(1);
    expect(page.plays[0]).toMatchObject({
      playedAtMs: 1_700_000_000_000,
      precision: "exact",
      sourcePlayId: "1700000000:track-mbid",
      track: {
        service: "lastfm",
        id: "track-mbid",
        title: "Midnight City",
        artists: ["M83"],
        album: "Hurry Up, We're Dreaming",
        durationMs: 243_000,
        imageUrl: "https://img.test/extralarge.jpg",
        url: "https://www.last.fm/music/M83/_/Midnight+City",
      },
    });
  });

  it("skips the now-playing entry", () => {
    const nowPlaying = track({
      "@attr": { nowplaying: "true" },
      date: undefined,
    });

    const page = recentPage(
      decodeRecent(recentResponse([nowPlaying, track()])),
    );

    expect(page.plays).toHaveLength(1);
    expect(page.plays[0]?.track.title).toBe("Midnight City");
  });

  it("skips a track with no scrobble time", () => {
    const page = recentPage(
      decodeRecent(recentResponse([track({ date: undefined })])),
    );

    expect(page.plays).toEqual([]);
  });

  it("accepts a single track object where an array is expected", () => {
    const page = recentPage(decodeRecent(recentResponse(track())));

    expect(page.plays).toHaveLength(1);
  });

  it("falls back to the normalised key when the MBID is empty", () => {
    const page = recentPage(
      decodeRecent(recentResponse([track({ mbid: "" })])),
    );

    expect(page.plays[0]?.track.id).toBe("norm:m83|midnight city");
    expect(page.plays[0]?.sourcePlayId).toBe(
      "1700000000:norm:m83|midnight city",
    );
  });

  it("skips a track with no title", () => {
    const page = recentPage(
      decodeRecent(recentResponse([track({ name: " " })])),
    );

    expect(page.plays).toEqual([]);
  });

  it("reports the counts a backfill pages with", () => {
    const page = recentPage(
      decodeRecent(
        recentResponse([track()], {
          page: "3",
          totalPages: "12",
          total: "2391",
        }),
      ),
    );

    expect(page).toMatchObject({ page: 3, totalPages: 12, total: 2391 });
  });
});

describe("track identity", () => {
  it("prefers the MusicBrainz id", () => {
    expect(trackId("M83", "Midnight City", "mbid-1")).toBe("mbid-1");
  });

  it("ignores a blank MusicBrainz id", () => {
    expect(trackId("M83", "Midnight City", "  ")).toBe(
      "norm:m83|midnight city",
    );
  });

  it("takes the largest non-empty image", () => {
    const ref = trackRef(
      decodeRecent(
        recentResponse([
          track({
            image: [
              { size: "mega", "#text": "" },
              { size: "large", "#text": "https://img.test/large.jpg" },
            ],
          }),
        ]),
      ).recenttracks.track?.[0] ?? track(),
    );

    expect(ref.imageUrl).toBe("https://img.test/large.jpg");
  });
});

describe("mapping loved tracks", () => {
  it("keeps the loved time as an ISO timestamp", () => {
    const page = lovedPage(
      decodeLoved({
        lovedtracks: {
          track: track(),
          "@attr": { page: "1", totalPages: "1", total: "1" },
        },
      }),
    );

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      addedAt: new Date(1_700_000_000_000).toISOString(),
      track: { title: "Midnight City", service: "lastfm" },
    });
  });
});
