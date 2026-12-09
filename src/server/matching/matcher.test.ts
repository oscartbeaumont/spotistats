import { Effect, Layer, Option, Stream } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { MatchCache } from "../db/matchCache";
import { Flags, type FlagsSource } from "../flags";
import { ServiceDisabled, ServiceNotSupported, ServiceUpstreamError } from "../services/errors";
import type { Catalog, CatalogQuery, ServiceConnection } from "../services/MusicService";
import type { MusicService } from "../services/MusicService";
import type { ServiceId, TrackRef } from "../services/model";
import { MusicServices } from "../services/registry";
import { fakeAuth, fakeService } from "../services/testDoubles";
import { matchCacheKey, Matcher, type MatcherService, searchQueries } from "./matcher";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const connection: ServiceConnection = {
  identityId: "identity-1",
  externalUserId: "external-user",
  accessToken: "access-token",
  scopes: ["read"],
};

const spotifyTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "spotify",
  id: "4uLU6hMCjMI75M1A2tKUQC",
  title: "Midnight City",
  artists: ["M83"],
  album: "Hurry Up, We're Dreaming",
  durationMs: 243_000,
  isrc: "GB55B1100082",
  ...overrides,
});

const appleTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "apple-music",
  id: "1440857781",
  title: "Midnight City",
  artists: ["M83"],
  album: "Hurry Up, We're Dreaming",
  durationMs: 243_000,
  isrc: null,
  ...overrides,
});

const youtubeTrack = (overrides: Partial<TrackRef> = {}): TrackRef => ({
  service: "youtube-music",
  id: "dQw4w9WgXcQ",
  title: "M83 - Midnight City (Official Audio)",
  artists: ["M83"],
  album: null,
  durationMs: 243_000,
  isrc: null,
  ...overrides,
});

interface CatalogDouble {
  readonly catalog: Catalog;
  /** The queries the matcher ran, in order. */
  readonly searches: CatalogQuery[];
  /** The ISRCs the matcher looked up, in order. */
  readonly isrcLookups: string[];
}

/**
 * A catalog that answers from a function, so a test can describe what the
 * upstream would return for each query and assert what was asked.
 */
const fakeCatalog = (options: {
  readonly supportsIsrc?: boolean;
  readonly byIsrc?: (isrc: string) => Option.Option<TrackRef>;
  readonly search?: (query: CatalogQuery) => ReadonlyArray<TrackRef>;
  readonly fail?: ServiceUpstreamError;
}): CatalogDouble => {
  const searches: CatalogQuery[] = [];
  const isrcLookups: string[] = [];

  return {
    searches,
    isrcLookups,
    catalog: {
      supportsIsrc: options.supportsIsrc ?? true,
      byIsrc: (_connection, isrc) => {
        isrcLookups.push(isrc);

        return Effect.succeed(options.byIsrc?.(isrc) ?? Option.none<TrackRef>());
      },
      search: (_connection, query) => {
        searches.push(query);

        if (options.fail !== undefined) return Stream.fail(options.fail);

        return Stream.fromIterable([options.search?.(query) ?? []]);
      },
    },
  };
};

const enabled: FlagsSource = {
  FLAGS_OVERRIDE: JSON.stringify({
    "service-apple-music": true,
    "service-youtube-music": true,
  }),
};

/**
 * The matcher with its two dependencies, composed once so the services share
 * a single lifecycle rather than being provided in separate calls.
 */
const matcherLayer = (
  services: readonly MusicService[],
  source: FlagsSource = enabled,
) =>
  Matcher.layer({ now: () => 1_000 }).pipe(
    Layer.provide(
      MusicServices.layer(services).pipe(Layer.provide(Flags.layer(source))),
    ),
    Layer.provide(MatchCache.layer),
  );

const withMatcher = <A, E>(
  services: readonly MusicService[],
  program: (matcher: MatcherService) => Effect.Effect<A, E>,
): Promise<A> =>
  test.run((sql) =>
    Effect.gen(function* () {
      return yield* program(yield* Matcher);
    }).pipe(
      Effect.provide(matcherLayer(services)),
      Effect.provideService(SqlClient, sql),
    ),
  );

const serviceWith = (id: ServiceId, catalog: Catalog): MusicService =>
  fakeService(id, { auth: fakeAuth(), catalog: Option.some(catalog) });

interface CacheRow {
  readonly sourceKey: string;
  readonly targetService: string;
  readonly targetId: string;
  readonly confidence: number;
  readonly updatedAt: number;
}

/**
 * The single cache row, or `undefined`. A confident match writes exactly one;
 * a review or a miss writes none.
 */
const cacheRow = (): CacheRow | undefined =>
  test.database
    .prepare(
      "SELECT source_key AS sourceKey, target_service AS targetService, target_id AS targetId, confidence, updated_at AS updatedAt FROM match_cache",
    )
    .get() as CacheRow | undefined;

describe("match", () => {
  it("matches by artist and title, then caches the answer", async () => {
    const double = fakeCatalog({ search: () => [appleTrack()] });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result.status).toBe("confident");
    expect(result.cached).toBe(false);
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
    expect(result.best?.id).toBe("1440857781");
    expect(result.best?.service).toBe("apple-music");
    expect(double.searches.map((query) => query.text)).toEqual(["M83 Midnight City"]);
    expect(double.searches[0]?.limit).toBe(10);
    expect(cacheRow()).toEqual({
      sourceKey: "isrc:GB55B1100082",
      targetService: "apple-music",
      targetId: "1440857781",
      confidence: result.confidence,
      updatedAt: 1_000,
    });
  });

  it("serves a repeat match from the cache without searching again", async () => {
    const double = fakeCatalog({ search: () => [appleTrack()] });
    const services = [serviceWith("apple-music", double.catalog)];

    await withMatcher(services, (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    const second = await withMatcher(services, (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(second.cached).toBe(true);
    expect(second.status).toBe("confident");
    expect(second.best?.id).toBe("1440857781");
    expect(second.confidence).toBe(1);
    expect(second.candidates).toHaveLength(1);
    expect(double.searches).toHaveLength(1);
  });

  it("does not cache a review", async () => {
    const double = fakeCatalog({
      search: () => [
        appleTrack({
          title: "Midnight City (Live)",
          artists: ["M83"],
        }),
      ],
    });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result.status).toBe("review");
    expect(result.best?.id).toBe("1440857781");
    expect(cacheRow()).toBeUndefined();
  });

  it("keeps the top five candidates for a review", async () => {
    const candidates = Array.from({ length: 8 }, (_value, index) =>
      appleTrack({
        id: `candidate-${index}`,
        title: `Something Else ${index}`,
        artists: ["Another Band"],
        durationMs: 300_000,
      }),
    );
    const double = fakeCatalog({ search: () => candidates });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result.status).not.toBe("confident");
    expect(result.candidates).toHaveLength(5);

    const scores = result.candidates.map((option) => option.score);

    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it("reports missing when the catalog has nothing", async () => {
    const double = fakeCatalog({ search: () => [] });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result).toMatchObject({
      status: "missing",
      confidence: 0,
      best: null,
      candidates: [],
      cached: false,
    });
    expect(double.searches.map((query) => query.text)).toEqual([
      "M83 Midnight City",
      "Midnight City",
    ]);
    expect(cacheRow()).toBeUndefined();
  });

  it("falls back to the title when the artist query finds nothing", async () => {
    const double = fakeCatalog({
      search: (query) => (query.text === "Midnight City" ? [appleTrack()] : []),
    });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result.status).toBe("confident");
    expect(double.searches.map((query) => query.text)).toEqual([
      "M83 Midnight City",
      "Midnight City",
    ]);
  });

  it("trusts an ISRC lookup and skips the search", async () => {
    const double = fakeCatalog({
      byIsrc: (isrc) =>
        isrc === "GB55B1100082"
          ? Option.some(appleTrack({ isrc: null }))
          : Option.none(),
    });

    const result = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(result.status).toBe("confident");
    expect(result.confidence).toBe(1);
    expect(result.best?.id).toBe("1440857781");
    expect(double.isrcLookups).toEqual(["GB55B1100082"]);
    expect(double.searches).toEqual([]);
    expect(cacheRow()?.targetId).toBe("1440857781");
  });

  it("does not cache an ISRC answer for a different recording", async () => {
    // Same title, artist and duration, but the catalog answered with another
    // ISRC. That is a different recording however similar it looks, so it is
    // not the source ISRC's exact answer and must not be cached as one.
    const double = fakeCatalog({
      byIsrc: () =>
        Option.some(
          appleTrack({
            id: "different-recording",
            isrc: "GB55B1100099",
          }),
        ),
      search: () => [],
    });

    const result = await withMatcher(
      [serviceWith("apple-music", double.catalog)],
      (matcher) =>
        matcher.match(spotifyTrack(), {
          service: "apple-music",
          connection,
        }),
    );

    // The exact shortcut is skipped, so the lookup falls through to the
    // search path; the answer is still offered but is not cached as the
    // source ISRC exact answer.
    expect(double.searches).toHaveLength(1);
    expect(result.best?.id).toBe("different-recording");
    expect(cacheRow()).toBeUndefined();
  });

  it("searches when the ISRC lookup finds nothing", async () => {
    const double = fakeCatalog({ search: () => [appleTrack()] });

    await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(double.isrcLookups).toEqual(["GB55B1100082"]);
    expect(double.searches).toHaveLength(1);
  });

  it("skips the ISRC lookup for a catalog that does not support it", async () => {
    const double = fakeCatalog({ supportsIsrc: false, search: () => [appleTrack()] });

    await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "apple-music", connection }),
    );

    expect(double.isrcLookups).toEqual([]);
    expect(double.searches).toHaveLength(1);
  });

  it("matches a YouTube upload by parsing the artist out of the title", async () => {
    const double = fakeCatalog({ search: () => [youtubeTrack()] });
    const source = spotifyTrack({
      title: "Midnight City",
      artists: ["M83"],
      album: null,
      durationMs: 243_000,
    });

    const result = await withMatcher([serviceWith("youtube-music", double.catalog)], (matcher) =>
      matcher.match(source, { service: "youtube-music", connection }),
    );

    expect(result.status).toBe("confident");
    expect(result.best?.id).toBe("dQw4w9WgXcQ");
  });

  it("matches a YouTube Topic result whose uploader is in the artist field", async () => {
    const double = fakeCatalog({
      search: () => [
        youtubeTrack({
          title: "Midnight City",
          artists: ["M83 - Topic"],
          album: null,
        }),
      ],
    });

    const result = await withMatcher([serviceWith("youtube-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack(), { service: "youtube-music", connection }),
    );

    expect(result.status).toBe("confident");
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
    expect(result.best?.id).toBe("dQw4w9WgXcQ");
  });  it("fails ServiceNotSupported when the service has no catalog", async () => {
    const error = await withMatcher([fakeService("apple-music")], (matcher) =>
      Effect.flip(matcher.match(spotifyTrack(), { service: "apple-music", connection })),
    );

    expect(error).toBeInstanceOf(ServiceNotSupported);
    expect(error).toMatchObject({ service: "apple-music", capability: "catalog" });
  });

  it("fails ServiceDisabled when the target's flag is off", async () => {
    const double = fakeCatalog({ search: () => [appleTrack()] });
    const error = await test.run((sql) =>
      Effect.gen(function* () {
        const matcher = yield* Matcher;

        return yield* Effect.flip(
          matcher.match(spotifyTrack(), { service: "apple-music", connection }),
        );
      }).pipe(
        Effect.provide(
          matcherLayer([serviceWith("apple-music", double.catalog)], {}),
        ),
        Effect.provideService(SqlClient, sql),
      ),
    );

    expect(error).toBeInstanceOf(ServiceDisabled);
    expect(double.searches).toEqual([]);
  });

  it("propagates a declared catalog failure", async () => {
    const failure = new ServiceUpstreamError({
      service: "apple-music",
      status: 500,
      message: "catalog exploded",
    });
    const double = fakeCatalog({ fail: failure });

    const error = await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      Effect.flip(matcher.match(spotifyTrack(), { service: "apple-music", connection })),
    );

    expect(error).toBe(failure);
  });

  it("matches a track with no ISRC by the source id", async () => {
    const double = fakeCatalog({ search: () => [appleTrack()] });

    await withMatcher([serviceWith("apple-music", double.catalog)], (matcher) =>
      matcher.match(spotifyTrack({ isrc: null }), {
        service: "apple-music",
        connection,
      }),
    );

    expect(cacheRow()?.sourceKey).toBe("spotify:4uLU6hMCjMI75M1A2tKUQC");
  });
});

describe("matchCacheKey", () => {
  it("uses a normalised ISRC first", () => {
    expect(matchCacheKey(spotifyTrack({ isrc: "gb-55b-110-0082" }))).toBe(
      "isrc:GB55B1100082",
    );
  });

  it("falls back to the source service and id", () => {
    expect(matchCacheKey(spotifyTrack({ isrc: null }))).toBe(
      "spotify:4uLU6hMCjMI75M1A2tKUQC",
    );
  });

  it("falls back to a normalised key with a five-second duration bucket", () => {
    expect(
      matchCacheKey(
        spotifyTrack({ id: "  ", isrc: null, durationMs: 243_400, title: "Midnight City (Live)" }),
      ),
    ).toBe("norm:m83|midnight city|49");
    expect(matchCacheKey(spotifyTrack({ id: "", isrc: null, durationMs: null }))).toBe(
      "norm:m83|midnight city|unknown",
    );
  });
});

describe("searchQueries", () => {
  it("asks for artist and title first, then the title alone", () => {
    expect(searchQueries({ title: "Midnight City", artists: ["M83"] })).toEqual([
      "M83 Midnight City",
      "Midnight City",
    ]);
  });

  it("asks once when there is no artist", () => {
    expect(searchQueries({ title: "Midnight City", artists: [] })).toEqual([
      "Midnight City",
    ]);
  });

  it("does not repeat an identical query", () => {
    expect(searchQueries({ title: "M83 Midnight City", artists: ["M83"] })).toEqual([
      "M83 Midnight City",
    ]);
  });
});