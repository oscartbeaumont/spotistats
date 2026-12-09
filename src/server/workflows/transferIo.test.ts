import { Effect, Option, Stream } from "effect";
import { describe, expect, it } from "vitest";

import type { MatcherService } from "../matching/matcher";
import type { Catalog, ServiceConnection } from "../services/MusicService";
import type { TrackRef } from "../services/model";
import { emptyReader, fakeService } from "../services/testDoubles";
import type { StoredTrackLinks } from "../userStore/query";
import { createTransferIo, type TransferIoDeps } from "./transferIo";

/**
 * The store resolver is the seam these tests drive: a direct target ref must
 * skip the catalog entirely, an ISRC-less track must be enriched first, and a
 * miss or store failure must leave the ordinary matcher in charge.
 */

const connection: ServiceConnection = {
  identityId: "identity-1",
  externalUserId: "user-1",
  accessToken: "token",
  scopes: ["read"],
};

const sourceTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "youtube-music",
  id: "yt-1",
  title: "Midnight City",
  artists: ["M83"],
  album: "Hurry Up, We're Dreaming",
  durationMs: 243_000,
  isrc: null,
  imageUrl: null,
  url: "https://music.youtube.com/watch?v=yt-1",
  ...overrides,
});

const catalog: Catalog = {
  supportsIsrc: true,
  byIsrc: () => Effect.succeed(Option.none<TrackRef>()),
  search: () => Stream.empty,
};

interface Harness {
  readonly io: ReturnType<typeof createTransferIo>;
  readonly seen: TrackRef[];
  readonly lookups: TrackRef[];
}

const makeIo = (
  resolveStoredTrack?: (
    track: TrackRef,
  ) => Promise<StoredTrackLinks | null>,
): Harness => {
  const seen: TrackRef[] = [];
  const lookups: TrackRef[] = [];
  const matcher: MatcherService = {
    match: (track) => {
      seen.push(track);

      const best: TrackRef = {
        ...track,
        service: "spotify",
        id: `spotify-${track.id}`,
        url: null,
      };

      return Effect.succeed({
        status: "confident",
        confidence: 1,
        best,
        candidates: [{ track: best, score: 1 }],
        sourceKey: track.id,
        cached: false,
      });
    },
  };
  const deps: TransferIoDeps = {
    jobId: "job-1",
    accountId: "account-1",
    snapshots: {
      put: async () => {},
      get: async () => undefined,
      cleanup: async () => {},
    },
    step: {
      do: async <A>(_name: string, run: () => Promise<A>) => run(),
      sleep: async () => {},
      waitForEvent: async () => {
        throw new Error("the matching tests never wait for a review");
      },
    },
    publish: async () => {},
    storeItems: async () => {},
    source: {
      kind: "service",
      service: "youtube-music",
      library: emptyReader,
      connection: async () => connection,
      selection: {
        playlists: "all",
        likedTracks: false,
        savedAlbums: false,
        followedArtists: false,
      },
    },
    target: {
      service: fakeService("spotify", { catalog: Option.some(catalog) }),
      connection: async () => connection,
    },
    matcher,
    resolveStoredTrack:
      resolveStoredTrack === undefined
        ? undefined
        : async (track) => {
            lookups.push(track);

            return resolveStoredTrack(track);
          },
    isCancelled: async () => false,
    writeReport: async () => null,
  };

  return { io: createTransferIo(deps), seen, lookups };
};

describe("transfer matching with the account's stored links", () => {
  it("uses a stored target ref directly and skips the matcher", async () => {
    const links: StoredTrackLinks = {
      isrc: "GB55B1100082",
      refs: [
        {
          service: "spotify",
          id: "sp-9",
          url: "https://open.spotify.com/track/sp-9",
        },
        { service: "youtube-music", id: "yt-1", url: null },
      ],
    };
    const harness = makeIo(async () => links);

    const result = await harness.io.match(sourceTrack());

    expect(result.kind).toBe("ok");

    if (result.kind !== "ok") return;

    expect(result.outcome.status).toBe("confident");
    expect(result.outcome.best).toMatchObject({
      service: "spotify",
      id: "sp-9",
      url: "https://open.spotify.com/track/sp-9",
      title: "Midnight City",
      artists: ["M83"],
    });
    expect(result.outcome.candidates).toEqual([result.outcome.best]);
    expect(harness.seen).toHaveLength(0);
    expect(harness.lookups).toHaveLength(1);
  });

  it("enriches an ISRC-less source track before the matcher", async () => {
    const harness = makeIo(async () => ({
      isrc: "GB55B1100082",
      refs: [{ service: "youtube-music", id: "yt-1", url: null }],
    }));

    const result = await harness.io.match(sourceTrack());

    expect(result.kind).toBe("ok");
    expect(harness.seen).toHaveLength(1);
    expect(harness.seen[0]).toMatchObject({
      service: "youtube-music",
      id: "yt-1",
      isrc: "GB55B1100082",
    });
  });

  it("falls back to the matcher when the lookup misses or fails", async () => {
    const miss = makeIo(async () => null);
    const failure = makeIo(async () => {
      throw new Error("the store is unavailable");
    });

    const missed = await miss.io.match(sourceTrack());
    const failed = await failure.io.match(sourceTrack());

    expect(missed.kind).toBe("ok");
    expect(failed.kind).toBe("ok");
    expect(miss.seen).toHaveLength(1);
    expect(failure.seen).toHaveLength(1);
    expect(miss.seen[0]?.isrc).toBeNull();
    expect(failure.seen[0]?.isrc).toBeNull();
  });
});
