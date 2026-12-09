import { Effect, Layer, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Identity } from "./db/identities";
import { Identities } from "./db/identities";
import { RankingUnavailable, Rankings } from "./rankings";
import { capabilitiesOf, defineMusicService } from "./services/capabilities";
import type { MusicService, OAuthProvider, TopSource } from "./services/MusicService";
import { MusicServices } from "./services/registry";
import { createSpotifyService } from "./services/spotify";
import { IdentityTokens } from "./services/tokens";

const identity: Identity = {
  id: "identity-1",
  accountId: "account-1",
  service: "spotify",
  externalUserId: "spotify-user",
  displayName: "Dana",
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "user-top-read",
  accessTokenEnc: "sealed",
  accessExpiresAt: null,
  refreshTokenEnc: null,
  status: "active",
  historySync: "off",
  historyConsentedAt: null,
  syncCursor: null,
  nextSyncAfter: 0,
  lastSyncAt: null,
  lastError: null,
  createdAt: 0,
  updatedAt: 0,
};

const auth: OAuthProvider = {
  supportsPkce: true,
  scopes: { read: [], write: [] },
  authorizeUrl: () => "https://example.test/authorize",
  exchangeCode: () =>
    Effect.succeed({ accessToken: "", refreshToken: null, expiresInMs: null, scopes: [] }),
  refresh: () =>
    Effect.succeed({ accessToken: "", refreshToken: null, expiresInMs: null, scopes: [] }),
  identity: () =>
    Effect.succeed({
      externalUserId: "spotify-user",
      displayName: null,
      email: null,
      avatarUrl: null,
    }),
};

const serviceWith = (top: Option.Option<TopSource>): MusicService =>
  defineMusicService({
    id: "spotify",
    auth,
    history: Option.none(),
    backfill: Option.none(),
    nowPlaying: Option.none(),
    top,
    libraryRead: Option.none(),
    libraryWrite: Option.none(),
    catalog: Option.none(),
  });

/** The platform's opaque id, stood in for by its name. */
const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

/**
 * A real Spotify ranking source. The top list is the part that used to stop
 * after one page, so the connection between its `nextOffset` and the API's
 * `hasMore` is tested through the actual implementation rather than a double.
 */
const spotifyTop = (): TopSource => {
  const spotify = createSpotifyService(
    {
      SPOTIFY_CLIENT_ID: "client-id",
      SPOTIFY_CLIENT_SECRET: "client-secret",
      UPSTREAM_LIMITER: {
        idFromName: idOf,
        get: () => ({
          acquire: async () => ({ kind: "granted" as const, grantedAtMs: 0 }),
          report429: async () => ({ kind: "reported" as const }),
        }),
      },
    },
    { upstream: { maxAttempts: 1, sleep: () => Effect.void, random: () => 0 } },
  );

  return Option.getOrThrow(spotify.top);
};

const spotifyTrackPage = (total: number, count: number) => ({
  items: Array.from({ length: count }, (_value, index) => ({
    id: `track-${index}`,
    name: `Track ${index}`,
    duration_ms: 180_000,
    external_urls: {
      spotify: `https://open.spotify.com/track/track-${index}`,
    },
    external_ids: { isrc: null },
    album: null,
    artists: [{ id: "artist-1", name: "Low Season" }],
  })),
  total,
  limit: count,
  offset: 0,
});

const topPage: TopSource = {
  scope: "full",
  top: () =>
    Stream.make({
      items: [
        {
          kind: "track",
          track: {
            service: "spotify",
            id: "track-1",
            title: "Neon Hours",
            artists: ["Low Season"],
            album: "Neon Hours",
            imageUrl: null,
            url: "https://open.spotify.com/track/track-1",
          },
        },
        {
          kind: "artist",
          artist: {
            service: "spotify",
            id: "artist-1",
            name: "Low Season",
            imageUrl: null,
            url: "https://open.spotify.com/artist/artist-1",
          },
        },
        {
          kind: "album",
          album: {
            service: "spotify",
            id: "album-1",
            title: "Neon Hours",
            artists: ["Low Season"],
            imageUrl: null,
            url: "https://open.spotify.com/album/album-1",
          },
        },
      ],
      nextOffset: 3,
    }),
};

const run = (
  options: {
    readonly identities?: readonly Identity[];
    readonly top?: Option.Option<TopSource>;
  } = {},
) => {
  const dependencies = Layer.mergeAll(
    Layer.mock(Identities, {
      listByAccount: () => Effect.succeed([...(options.identities ?? [identity])]),
    }),
    Layer.mock(MusicServices, {
      get: () => Effect.succeed(serviceWith(options.top ?? Option.some(topPage))),
      capabilities: () => capabilitiesOf("spotify"),
    }),
    Layer.mock(IdentityTokens, {
      get: () => Effect.succeed({ accessToken: "token", expiresAtMs: null }),
    }),
  );

  return Effect.flatMap(Rankings, (rankings) =>
    rankings.top("account-1", {
      service: "spotify",
      kind: "tracks",
      range: "4weeks",
      limit: 10,
      offset: 0,
    }),
  ).pipe(
    Effect.provide(Rankings.layer.pipe(Layer.provide(dependencies))),
    Effect.result,
    Effect.runPromise,
  );
};

afterEach(() => vi.unstubAllGlobals());

describe("native rankings", () => {
  it("maps a service page into the history row shape without play counts", async () => {
    const result = await run();

    expect(result._tag).toBe("Success");

    if (result._tag !== "Success") return;

    expect(result.success).toMatchObject({
      kind: "tracks",
      source: "spotify",
      hasMore: true,
      nextOffset: 3,
      total: null,
    });
    expect(result.success.rows).toEqual([
      {
        type: "track",
        service: "spotify",
        trackId: "track-1",
        name: "Neon Hours",
        artistNames: "Low Season",
        album: "Neon Hours",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/track/track-1",
        listens: null,
      },
      {
        type: "artist",
        service: "spotify",
        name: "Low Season",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/artist/artist-1",
        listens: null,
        tracks: null,
      },
      {
        type: "album",
        service: "spotify",
        name: "Neon Hours",
        artistNames: "Low Season",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/album/album-1",
        listens: null,
        tracks: null,
      },
    ]);
  });

  it("reports more pages when the ranking total exceeds one page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(spotifyTrackPage(100, 10))),
    );

    const result = await run({ top: Option.some(spotifyTop()) });

    expect(result._tag).toBe("Success");

    if (result._tag !== "Success") return;

    expect(result.success.rows).toHaveLength(10);
    expect(result.success.nextOffset).toBe(10);
    expect(result.success.hasMore).toBe(true);
  });

  it("reports a service with no connection as not connected", async () => {
    const result = await run({ identities: [] });

    expect(result._tag).toBe("Failure");

    if (result._tag !== "Failure") return;

    expect(result.failure).toBeInstanceOf(RankingUnavailable);
    expect(result.failure).toMatchObject({ reason: "not-connected" });
  });

  it("reports a service with no native rankings as unsupported", async () => {
    const result = await run({ top: Option.none() });

    expect(result._tag).toBe("Failure");

    if (result._tag !== "Failure") return;

    expect(result.failure).toMatchObject({ reason: "unsupported" });
  });
});