import { Effect, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcquireRequest, AcquireResult } from "../../limiter/bucket";
import type {
  LimiterNamespace,
  LimiterStub,
  UpstreamOptions,
} from "../../limiter/client";
import { nextPacificMidnightMs } from "../../limiter/pacific";
import type { ReportReply } from "../../limiter/protocol";
import { CAPABILITIES } from "../capabilities";
import type { ServiceConnection } from "../MusicService";
import type { AlbumRef, ArtistRef, TrackRef } from "../model";
import {
  artistNameFromChannel,
  createYouTubeMusicService,
  decodeHtmlEntities,
  isTopicChannel,
  likedVideosPlaylistId,
  parseIsoDurationMs,
} from "./index";

/** The platform's opaque id, stood in for by its name. */
const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const limiter = (overrides: Partial<LimiterStub> = {}): LimiterStub => ({
  acquire: async (): Promise<AcquireResult> => ({
    kind: "granted",
    grantedAtMs: 0,
  }),
  report429: async (): Promise<ReportReply> => ({ kind: "reported" }),
  ...overrides,
});

const namespaceOf = (stub: LimiterStub): LimiterNamespace => ({
  idFromName: idOf,
  get: () => stub,
});

/** A limiter that records what each call was charged. */
const recordingLimiter = () => {
  const requests: AcquireRequest[] = [];

  return {
    requests,
    stub: limiter({
      acquire: async (request) => {
        requests.push(request);

        return { kind: "granted", grantedAtMs: 0 };
      },
    }),
  };
};

const noWaiting: UpstreamOptions = {
  maxAttempts: 1,
  sleep: () => Effect.void,
  random: () => 0,
  baseDelayMs: 0,
};

let clock = 1_700_000_000_000;

const service = (
  stub: LimiterStub = limiter(),
  upstream: UpstreamOptions = noWaiting,
) =>
  createYouTubeMusicService(
    {
      GOOGLE_CLIENT_ID: "google-client-id",
      GOOGLE_CLIENT_SECRET: "google-client-secret",
      UPSTREAM_LIMITER: namespaceOf(stub),
    },
    { now: () => clock, upstream },
  );

const library = () => Option.getOrThrow(service().libraryRead);

const writer = (stub: LimiterStub = limiter()) =>
  Option.getOrThrow(service(stub).libraryWrite);

const catalog = () => Option.getOrThrow(service().catalog);

const artistSearch = () =>
  Option.getOrThrow(Option.fromNullishOr(catalog().artistSearch));

interface Call {
  readonly url: URL;
  readonly request: Request;
}

interface Route {
  readonly method?: string;
  readonly path: string | RegExp;
  readonly handler: (url: URL, request: Request) => Response | Promise<Response>;
}

/**
 * Routes every request through a hand-written YouTube stub and records what
 * was asked for, so a test can assert both the mapped model and the endpoint.
 */
const stubFetch = (routes: ReadonlyArray<Route>): Call[] => {
  const calls: Call[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      const route = routes.find(
        (candidate) =>
          (candidate.method === undefined || candidate.method === request.method) &&
          (typeof candidate.path === "string"
            ? url.pathname === candidate.path
            : candidate.path.test(url.pathname)),
      );

      calls.push({ url, request });

      if (route === undefined) {
        throw new Error(`Unexpected request ${request.method} ${url.pathname}`);
      }

      return route.handler(url, request);
    }),
  );

  return calls;
};

const connection = (
  overrides: Partial<ServiceConnection> = {},
): ServiceConnection => ({
  identityId: "identity-1",
  externalUserId: "google-user-1",
  accessToken: "access-token",
  scopes: [],
  ...overrides,
});

const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(effect);

const collect = <A, E>(
  stream: Stream.Stream<A, E, never>,
): Promise<ReadonlyArray<A>> => Effect.runPromise(Stream.runCollect(stream));

/** The fields the assertions read off a declared failure. */
interface TestFailure {
  readonly _tag: string;
  readonly service?: string;
  readonly capability?: string;
  readonly resetsAtMs?: number;
}

const failure = async (promise: Promise<unknown>): Promise<TestFailure> => {
  const error = await promise.then(
    () => {
      throw new Error("Expected the effect to fail");
    },
    (reason: unknown) => reason,
  );

  return error as TestFailure;
};

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status });

const thumbnails = {
  default: { url: "https://i.test/default.jpg" },
  high: { url: "https://i.test/high.jpg" },
  maxres: { url: "https://i.test/maxres.jpg" },
};

interface PlaylistFixture {
  id: string;
  snippet: {
    title?: string;
    description?: string;
    channelTitle?: string;
    publishedAt?: string;
    thumbnails?: typeof thumbnails;
  };
  status: { privacyStatus?: string };
  contentDetails: { itemCount?: number | null };
}

const playlist = (
  index: number,
  overrides: Partial<PlaylistFixture> = {},
): PlaylistFixture => ({
  id: `playlist-${index}`,
  snippet: {
    title: `Demo Playlist ${index}`,
    description: "Mine",
    channelTitle: "Demo Listener",
    publishedAt: "2025-01-01T00:00:00Z",
    thumbnails,
  },
  status: { privacyStatus: "private" },
  contentDetails: { itemCount: 3 },
  ...overrides,
});

interface PlaylistItemFixture {
  id: string;
  snippet: {
    title?: string;
    videoOwnerChannelTitle?: string;
    videoOwnerChannelId?: string;
    publishedAt?: string;
    position?: number;
    thumbnails?: typeof thumbnails;
    resourceId?: { kind?: string; videoId?: string | null };
  };
  contentDetails: { videoId?: string | null; videoPublishedAt?: string };
}

const playlistItem = (
  index: number,
  overrides: Partial<PlaylistItemFixture> = {},
): PlaylistItemFixture => ({
  id: `item-${index}`,
  snippet: {
    title: `Demo Track ${index}`,
    videoOwnerChannelTitle: `Demo Artist ${index} - Topic`,
    videoOwnerChannelId: `channel-${index}`,
    publishedAt: "2026-01-01T00:00:00Z",
    position: index,
    thumbnails,
    resourceId: { kind: "youtube#video", videoId: `video-${index}` },
  },
  contentDetails: {
    videoId: `video-${index}`,
    videoPublishedAt: "2025-06-01T00:00:00Z",
  },
  ...overrides,
});

const subscription = (channelId: string, title: string) => ({
  id: `subscription-${channelId}`,
  snippet: {
    title,
    thumbnails,
    resourceId: { kind: "youtube#channel", channelId },
  },
});

const searchResult = (index: number) => ({
  id: { kind: "youtube#video", videoId: `video-${index}` },
  snippet: {
    title: `Demo Artist - Demo Track ${index} (Official Audio)`,
    channelTitle: "Demo Artist - Topic",
    thumbnails,
  },
});

const video = (index: number, duration = "PT3M45S") => ({
  id: `video-${index}`,
  contentDetails: { duration },
});

const youtubeTrack = (index: number): TrackRef => ({
  service: "youtube-music",
  id: `video-${index}`,
  isrc: null,
  title: `Demo Track ${index}`,
  artists: ["Demo Artist"],
  album: null,
  durationMs: 200_000,
  imageUrl: null,
  url: null,
});

const youtubeArtist = (index: number): ArtistRef => ({
  service: "youtube-music",
  id: `channel-${index}`,
  name: `Demo Artist ${index}`,
  imageUrl: null,
  url: null,
});

const youtubeAlbum = (index: number): AlbumRef => ({
  service: "youtube-music",
  id: `album-${index}`,
  upc: null,
  title: `Demo Album ${index}`,
  artists: ["Demo Artist"],
  imageUrl: null,
  url: null,
});

interface TokenFixture {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string | undefined;
}

const tokenResponse = (overrides: Partial<TokenFixture> = {}): TokenFixture => ({
  access_token: "fresh-access-token",
  token_type: "Bearer",
  expires_in: 3_600,
  refresh_token: "fresh-refresh-token",
  scope:
    "openid email profile https://www.googleapis.com/auth/youtube.readonly",
  ...overrides,
});

afterEach(() => vi.unstubAllGlobals());

describe("helpers", () => {
  it("decodes the HTML entities the API escapes", () => {
    expect(decodeHtmlEntities("Rock &amp; Roll")).toBe("Rock & Roll");
    expect(decodeHtmlEntities("It&#39;s &#x27;Live&#x27;")).toBe(
      "It's 'Live'",
    );
    expect(decodeHtmlEntities("Simon &amp; Garfunkel &lt;3")).toBe(
      "Simon & Garfunkel <3",
    );
    // An unknown or malformed entity is left exactly as it arrived.
    expect(decodeHtmlEntities("&unknown; &amp")).toBe("&unknown; &amp");
  });

  it("reads Topic channels and their artist names", () => {
    expect(isTopicChannel("Aster - Topic")).toBe(true);
    expect(isTopicChannel("Aster – Topic")).toBe(true);
    expect(isTopicChannel("AsterVEVO")).toBe(false);
    expect(artistNameFromChannel("Aster - Topic")).toBe("Aster");
    expect(artistNameFromChannel("AsterVEVO")).toBe("AsterVEVO");
  });

  it("parses ISO 8601 durations", () => {
    expect(parseIsoDurationMs("PT3M45S")).toBe(225_000);
    expect(parseIsoDurationMs("PT1H2M3S")).toBe(3_723_000);
    expect(parseIsoDurationMs("PT45S")).toBe(45_000);
    expect(parseIsoDurationMs("PT0.5S")).toBe(500);
    // A live stream has no known length, and a malformed value is unknown too.
    expect(parseIsoDurationMs("P0D")).toBeNull();
    expect(parseIsoDurationMs("")).toBeNull();
    expect(parseIsoDurationMs(null)).toBeNull();
  });
});

describe("auth", () => {
  it("advertises the read and write scopes from the spec", () => {
    const youtube = service();

    expect(youtube.auth.supportsPkce).toBe(true);
    expect(youtube.auth.scopes.read).toEqual([
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/youtube.readonly",
    ]);
    expect(youtube.auth.scopes.write).toEqual([
      "https://www.googleapis.com/auth/youtube",
    ]);
  });

  it("builds an offline, PKCE authorize URL", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-1",
        redirectUri: "https://spotistats.test/api/auth/youtube-music/callback",
        scopes: ["openid", "https://www.googleapis.com/auth/youtube.readonly"],
        codeChallenge: "challenge-1",
      }),
    );

    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.pathname).toBe("/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("google-client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://spotistats.test/api/auth/youtube-music/callback",
    );
    expect(url.searchParams.get("scope")).toBe(
      "openid https://www.googleapis.com/auth/youtube.readonly",
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    // A first grant shows Google's consent screen on its own.
    expect(url.searchParams.get("prompt")).toBeNull();
  });

  it("asks for the consent dialog when a scope upgrade needs a new refresh token", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-1",
        redirectUri: "https://spotistats.test/callback",
        scopes: ["https://www.googleapis.com/auth/youtube"],
        forceConsent: true,
      }),
    );

    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("exchanges a code with the client secret and the PKCE verifier", async () => {
    let body = "";
    stubFetch([
      {
        method: "POST",
        path: "/token",
        handler: async (_url, request) => {
          body = await request.text();

          return json(tokenResponse());
        },
      },
    ]);

    const tokens = await run(
      service().auth.exchangeCode({
        code: "code-1",
        redirectUri: "https://spotistats.test/callback",
        codeVerifier: "verifier-1",
      }),
    );

    const params = new URLSearchParams(body);

    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code")).toBe("code-1");
    expect(params.get("redirect_uri")).toBe("https://spotistats.test/callback");
    expect(params.get("client_id")).toBe("google-client-id");
    expect(params.get("client_secret")).toBe("google-client-secret");
    expect(params.get("code_verifier")).toBe("verifier-1");
    expect(tokens).toEqual({
      accessToken: "fresh-access-token",
      refreshToken: "fresh-refresh-token",
      expiresInMs: 3_600_000,
      scopes: [
        "openid",
        "email",
        "profile",
        "https://www.googleapis.com/auth/youtube.readonly",
      ],
    });
  });

  it("refreshes a token and keeps a rotated refresh token", async () => {
    let body = "";
    stubFetch([
      {
        method: "POST",
        path: "/token",
        handler: async (_url, request) => {
          body = await request.text();

          return json(
            tokenResponse({
              access_token: "rotated-access",
              refresh_token: "rotated-refresh",
            }),
          );
        },
      },
    ]);

    const tokens = await run(
      service().auth.refresh({
        refreshToken: "old-refresh",
        externalUserId: "google-user-1",
      }),
    );

    expect(new URLSearchParams(body).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(body).get("refresh_token")).toBe("old-refresh");
    expect(tokens.accessToken).toBe("rotated-access");
    expect(tokens.refreshToken).toBe("rotated-refresh");
  });

  it("accepts a refresh response that omits the scope list", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/token",
        handler: () => json(tokenResponse({ scope: undefined })),
      },
    ]);

    const tokens = await run(
      service().auth.refresh({
        refreshToken: "refresh-token",
        externalUserId: "google-user-1",
      }),
    );

    expect(tokens.scopes).toEqual([]);
    expect(tokens.accessToken).toBe("fresh-access-token");
  });

  it("reports invalid_grant as an authorization failure, not an outage", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/token",
        handler: () =>
          json({ error: "invalid_grant", error_description: "expired" }, 400),
      },
    ]);

    expect(
      await failure(
        run(
          service().auth.refresh({
            refreshToken: "expired",
            externalUserId: "google-user-1",
          }),
        ),
      ),
    ).toMatchObject({ _tag: "ServiceUnauthorized", service: "youtube-music" });
  });

  it("keeps a 401 invalid_client as a server failure", async () => {
    // Google reports the application's own credentials as a 401. Reading the
    // body is what separates that from an expired user grant; treating it as
    // the latter would ask every connected account to sign in again.
    stubFetch([
      {
        method: "POST",
        path: "/token",
        handler: () =>
          json({ error: "invalid_client", error_description: "Unauthorized" }, 401),
      },
    ]);

    expect(
      await failure(
        run(
          service().auth.refresh({
            refreshToken: "refresh-token",
            externalUserId: "google-user-1",
          }),
        ),
      ),
    ).toMatchObject({ _tag: "ServiceUpstreamError", status: 401 });
  });

  it("maps the OIDC userinfo to a service identity", async () => {
    stubFetch([
      {
        path: "/v1/userinfo",
        handler: () =>
          json({
            sub: "google-user-1",
            name: "Demo &amp; Listener",
            email: "demo@example.com",
            verified_email: true,
            picture: "https://i.test/avatar.jpg",
          }),
      },
    ]);

    await expect(run(service().auth.identity("access-token"))).resolves.toEqual({
      externalUserId: "google-user-1",
      displayName: "Demo & Listener",
      email: "demo@example.com",
      emailVerified: true,
      avatarUrl: "https://i.test/avatar.jpg",
    });
  });
});

describe("capabilities", () => {
  it("derives the table entry for YouTube Music", () => {
    expect(service().capabilities).toEqual(CAPABILITIES["youtube-music"]);
  });

  it("has no history, now playing or top lists", () => {
    const youtube = service();

    expect(Option.isNone(youtube.history)).toBe(true);
    expect(Option.isNone(youtube.backfill)).toBe(true);
    expect(Option.isNone(youtube.nowPlaying)).toBe(true);
    expect(Option.isNone(youtube.top)).toBe(true);
  });
});

describe("library reads", () => {
  it("maps the user's playlists and follows page tokens", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/playlists",
        handler: (url) =>
          url.searchParams.get("pageToken") === null
            ? json({
                items: [
                  playlist(0, {
                    status: { privacyStatus: "public" },
                  }),
                  playlist(1, { id: likedVideosPlaylistId }),
                  playlist(2, { id: "WL" }),
                ],
                nextPageToken: "page-2",
              })
            : json({
                items: [playlist(3)],
                nextPageToken: null,
              }),
      },
    ]);

    const pages = await collect(library().playlists(connection()));
    const playlists = pages.flatMap((page) => page);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url.searchParams.get("mine")).toBe("true");
    expect(calls[0]?.url.searchParams.get("part")).toBe(
      "snippet,contentDetails,status",
    );
    expect(calls[1]?.url.searchParams.get("pageToken")).toBe("page-2");
    // The system playlists are read through their own parts, not offered as
    // transfer sources.
    expect(playlists.map((item) => item.id)).toEqual([
      "playlist-0",
      "playlist-3",
    ]);
    expect(playlists[0]).toMatchObject({
      name: "Demo Playlist 0",
      description: "Mine",
      public: true,
      ownedByUser: true,
      trackCount: 3,
      imageUrl: "https://i.test/maxres.jpg",
    });
    expect(playlists[1]).toMatchObject({ public: false });
  });

  it("reads playlist items in order, keeping the uploader channel", async () => {
    stubFetch([
      {
        path: "/youtube/v3/playlistItems",
        handler: () =>
          json({
            items: [
              playlistItem(0),
              playlistItem(1, {
                snippet: {
                  title: "Deleted video",
                  // A removed upload keeps the row but loses its video id.
                  resourceId: { videoId: "gone" },
                },
                contentDetails: {},
              }),
              playlistItem(2, { snippet: { title: "Private video" } }),
            ],
            nextPageToken: null,
          }),
      },
    ]);

    const pages = await collect(library().playlistItems(connection(), "playlist-9"));
    const tracks = pages.flatMap((page) => page);

    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      addedAt: "2026-01-01T00:00:00Z",
      track: {
        service: "youtube-music",
        id: "video-0",
        title: "Demo Track 0",
        // The raw Topic channel, which T19 reads as the channel.
        artists: ["Demo Artist 0 - Topic"],
        // The artist ref keeps that same display name so the stats join on
        // name matches, while the id and URL make the link direct.
        artistRefs: [
          {
            service: "youtube-music",
            id: "channel-0",
            name: "Demo Artist 0 - Topic",
            imageUrl: null,
            url: "https://www.youtube.com/channel/channel-0",
          },
        ],
        durationMs: null,
      },
    });
  });

  it("reads liked videos from the LL system playlist", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/playlistItems",
        handler: () => json({ items: [playlistItem(4)], nextPageToken: null }),
      },
    ]);

    const pages = await collect(library().likedTracks(connection()));

    expect(calls[0]?.url.searchParams.get("playlistId")).toBe(
      likedVideosPlaylistId,
    );
    expect(pages.flatMap((page) => page)).toHaveLength(1);
  });

  it("fails saved albums with the declared unsupported capability", async () => {
    stubFetch([]);

    expect(
      await failure(run(Stream.runCollect(library().savedAlbums(connection())))),
    ).toMatchObject({
      _tag: "ServiceNotSupported",
      service: "youtube-music",
      capability: "savedAlbums",
    });
  });

  it("keeps Topic channels and music-flagged channels as artists", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/subscriptions",
        handler: () =>
          json({
            items: [
              subscription("channel-topic", "Aster - Topic"),
              subscription("channel-music", "Real Musician"),
              subscription("channel-vlogger", "A Vlogger"),
            ],
            nextPageToken: null,
          }),
      },
      {
        path: "/youtube/v3/channels",
        handler: (_url) =>
          json({
            items: [
              {
                id: "channel-music",
                topicDetails: {
                  topicCategories: ["https://en.wikipedia.org/wiki/Music"],
                },
              },
              {
                id: "channel-vlogger",
                topicDetails: {
                  topicCategories: ["https://en.wikipedia.org/wiki/Vlog"],
                },
              },
            ],
          }),
      },
    ]);

    const pages = await collect(library().followedArtists(connection()));
    const artists = pages.flatMap((page) => page);

    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/youtube/v3/subscriptions",
      "/youtube/v3/channels",
    ]);
    // Only the two non-Topic channels need the music lookup.
    expect(calls[1]?.url.searchParams.get("id")).toBe(
      "channel-music,channel-vlogger",
    );
    expect(artists).toEqual([
      {
        service: "youtube-music",
        id: "channel-topic",
        name: "Aster",
        imageUrl: "https://i.test/maxres.jpg",
        url: "https://www.youtube.com/channel/channel-topic",
      },
      {
        service: "youtube-music",
        id: "channel-music",
        name: "Real Musician",
        imageUrl: "https://i.test/maxres.jpg",
        url: "https://www.youtube.com/channel/channel-music",
      },
    ]);
  });

  it("pages subscriptions with a page token", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/subscriptions",
        handler: (url) =>
          url.searchParams.get("pageToken") === null
            ? json({
                items: [subscription("channel-1", "Aster - Topic")],
                nextPageToken: "page-2",
              })
            : json({
                items: [subscription("channel-2", "Comet - Topic")],
                nextPageToken: null,
              }),
      },
    ]);

    const artists = (
      await collect(library().followedArtists(connection()))
    ).flatMap((page) => page);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.url.searchParams.get("pageToken")).toBe("page-2");
    expect(artists.map((artist) => artist.name)).toEqual(["Aster", "Comet"]);
  });
});

describe("library writes", () => {
  it("creates a private playlist by default", async () => {
    interface CreatedPlaylistBody {
      snippet: { title: string; description: string };
      status: { privacyStatus: string };
    }

    let body: CreatedPlaylistBody | null = null;
    stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/playlists",
        handler: async (_url, request) => {
          body = await request.json<CreatedPlaylistBody>();

          return json(
            playlist(0, {
              id: "created-playlist",
              snippet: { title: "Transferred", description: "From Spotify" },
              status: { privacyStatus: "private" },
              contentDetails: { itemCount: 0 },
            }),
            201,
          );
        },
      },
    ]);

    const created = await run(
      writer().createPlaylist(connection(), {
        name: "Transferred",
        description: "From Spotify",
      }),
    );

    expect(body).toEqual({
      snippet: { title: "Transferred", description: "From Spotify" },
      status: { privacyStatus: "private" },
    });
    expect(created).toMatchObject({
      id: "created-playlist",
      name: "Transferred",
      public: false,
      ownedByUser: true,
      trackCount: 0,
    });
  });

  it("adds playlist items one per request, in order", async () => {
    const bodies: Array<{
      snippet: { playlistId: string; resourceId: { videoId: string } };
    }> = [];
    stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/playlistItems",
        handler: async (_url, request) => {
          bodies.push(
            await request.json<{
              snippet: { playlistId: string; resourceId: { videoId: string } };
            }>(),
          );

          return json({ id: "item" }, 201);
        },
      },
    ]);

    await run(
      writer().addToPlaylist(connection(), "playlist-1", [
        youtubeTrack(0),
        youtubeTrack(1),
        // A ref from another service cannot be written to YouTube.
        { ...youtubeTrack(2), service: "spotify" as const },
      ]),
    );

    expect(bodies.map((body) => body.snippet.resourceId.videoId)).toEqual([
      "video-0",
      "video-1",
    ]);
    expect(bodies[0]?.snippet.playlistId).toBe("playlist-1");
  });

  it("likes videos one per request through videos.rate", async () => {
    const calls = stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/videos/rate",
        handler: () => new Response(null, { status: 204 }),
      },
    ]);

    await run(writer().likeTracks(connection(), [youtubeTrack(0), youtubeTrack(1)]));

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url.searchParams.get("id")).toBe("video-0");
    expect(calls[0]?.url.searchParams.get("rating")).toBe("like");
    expect(calls[1]?.url.searchParams.get("id")).toBe("video-1");
  });

  it("rejects saved albums instead of silently losing them", async () => {
    stubFetch([]);

    expect(
      await failure(run(writer().saveAlbums(connection(), [youtubeAlbum(0)]))),
    ).toMatchObject({
      _tag: "ServiceNotSupported",
      capability: "savedAlbums",
    });
  });

  it("follows artists by subscribing to their channels", async () => {
    const bodies: Array<{
      snippet: { resourceId: { kind: string; channelId: string } };
    }> = [];
    stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/subscriptions",
        handler: async (_url, request) => {
          bodies.push(
            await request.json<{
              snippet: { resourceId: { kind: string; channelId: string } };
            }>(),
          );

          return json({ id: "subscription" }, 201);
        },
      },
    ]);

    await run(
      writer().followArtists(connection(), [
        youtubeArtist(0),
        { ...youtubeArtist(1), service: "spotify" as const },
      ]),
    );

    expect(bodies).toEqual([
      {
        snippet: {
          resourceId: { kind: "youtube#channel", channelId: "channel-0" },
        },
      },
    ]);
  });
});

describe("catalog", () => {
  it("has no ISRC lookup and makes no request for one", async () => {
    const calls = stubFetch([]);

    const found = await run(catalog().byIsrc(connection(), "USRC17607839"));

    expect(Option.isNone(found)).toBe(true);
    expect(catalog().supportsIsrc).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("searches music videos and fills durations from videos.list", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () =>
          json({
            items: [searchResult(0), searchResult(1)],
            nextPageToken: null,
          }),
      },
      {
        path: "/youtube/v3/videos",
        handler: () =>
          json({
            items: [video(0, "PT3M45S"), video(1, "P0D")],
          }),
      },
    ]);

    const pages = await collect(
      catalog().search(connection(), { text: "Demo Artist Demo Track", limit: 10 }),
    );
    const tracks = pages.flatMap((page) => page);

    expect(calls[0]?.url.searchParams.get("type")).toBe("video");
    expect(calls[0]?.url.searchParams.get("videoCategoryId")).toBe("10");
    expect(calls[0]?.url.searchParams.get("maxResults")).toBe("10");
    expect(calls[0]?.url.searchParams.get("q")).toBe("Demo Artist Demo Track");
    expect(calls[1]?.url.searchParams.get("id")).toBe("video-0,video-1");
    expect(tracks[0]).toMatchObject({
      service: "youtube-music",
      id: "video-0",
      title: "Demo Artist - Demo Track 0 (Official Audio)",
      artists: ["Demo Artist - Topic"],
      durationMs: 225_000,
      url: "https://www.youtube.com/watch?v=video-0",
    });
    // A live stream's zero duration is unknown, not a three-second song.
    expect(tracks[1]?.durationMs).toBeNull();
  });

  it("caps a search at the API's 50-result maximum", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () => json({ items: [], nextPageToken: null }),
      },
    ]);

    await collect(catalog().search(connection(), { text: "anything", limit: 500 }));

    expect(calls[0]?.url.searchParams.get("maxResults")).toBe("50");
    // An empty result needs no duration lookup.
    expect(calls).toHaveLength(1);
  });

  it("finds a followed artist by its exact channel name", async () => {
    const calls = stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () =>
          json({
            items: [
              {
                id: { kind: "youtube#channel", channelId: "channel-1" },
                snippet: { title: "Demo Artist" },
              },
            ],
          }),
      },
    ]);

    const found = await run(artistSearch()(connection(), "Demo Artist"));

    expect(calls[0]?.url.searchParams.get("type")).toBe("channel");
    expect(Option.getOrThrow(found)).toMatchObject({
      service: "youtube-music",
      id: "channel-1",
      name: "Demo Artist",
    });
  });

  it("refuses a channel whose name differs from the requested artist", async () => {
    stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () =>
          json({
            items: [
              {
                id: { kind: "youtube#channel", channelId: "channel-1" },
                snippet: { title: "Someone Else" },
              },
            ],
          }),
      },
    ]);

    const found = await run(artistSearch()(connection(), "Demo Artist"));

    expect(Option.isNone(found)).toBe(true);
  });

  it("searches nothing for an empty query", async () => {
    const calls = stubFetch([]);

    expect(
      await collect(catalog().search(connection(), { text: "   " })),
    ).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("quota", () => {
  it("reports an exhausted budget with the Pacific reset instant", async () => {
    const reset = nextPacificMidnightMs(clock);
    const calls = stubFetch([]);
    const youtube = service(
      limiter({
        acquire: async () => ({ kind: "quota", quotaResetsAtMs: reset }),
      }),
    );

    const error = await failure(
      run(
        Stream.runCollect(
          Option.getOrThrow(youtube.libraryRead).playlists(connection()),
        ),
      ),
    );

    expect(error).toMatchObject({
      _tag: "ServiceQuotaExhausted",
      resetsAtMs: reset,
    });
    // The request is never sent: the budget is checked first.
    expect(calls).toHaveLength(0);
  });

  it("resumes the same call once the budget resets", async () => {
    let acquires = 0;
    const calls = stubFetch([
      {
        path: "/youtube/v3/playlists",
        handler: () => json({ items: [playlist(0)], nextPageToken: null }),
      },
    ]);
    const youtube = service(
      limiter({
        acquire: async () => {
          acquires += 1;

          return acquires === 1
            ? {
                kind: "quota",
                quotaResetsAtMs: nextPacificMidnightMs(clock),
              }
            : { kind: "granted", grantedAtMs: 0 };
        },
      }),
    );
    const playlists = Option.getOrThrow(youtube.libraryRead).playlists;

    expect(
      await failure(run(Stream.runCollect(playlists(connection())))),
    ).toMatchObject({ _tag: "ServiceQuotaExhausted" });

    // The workflow sleeps until `resetsAtMs` and calls again.
    clock = nextPacificMidnightMs(clock) + 1;

    const pages = await collect(playlists(connection()));

    expect(pages.flatMap((page) => page)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("resumes a write after the remaining budget resets, keeping completed writes", async () => {
    let acquires = 0;
    const written: string[] = [];
    stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/playlistItems",
        handler: async (_url, request) => {
          const body = await request.json<{
            snippet: { resourceId: { videoId: string } };
          }>();

          written.push(body.snippet.resourceId.videoId);

          return json({ id: "item" }, 201);
        },
      },
    ]);
    const youtube = service(
      limiter({
        acquire: async () => {
          acquires += 1;

          return acquires === 2
            ? {
                kind: "quota",
                quotaResetsAtMs: nextPacificMidnightMs(clock),
              }
            : { kind: "granted", grantedAtMs: 0 };
        },
      }),
    );
    const addToPlaylist = Option.getOrThrow(youtube.libraryWrite).addToPlaylist;

    expect(
      await failure(
        run(
          addToPlaylist(connection(), "playlist-1", [
            youtubeTrack(0),
            youtubeTrack(1),
          ]),
        ),
      ),
    ).toMatchObject({
      _tag: "ServiceQuotaExhausted",
      resetsAtMs: nextPacificMidnightMs(clock),
    });

    // The first item was written before the budget ran out. The workflow
    // resumes from the unwritten one after the reset.
    clock = nextPacificMidnightMs(clock) + 1;
    await run(addToPlaylist(connection(), "playlist-1", [youtubeTrack(1)]));

    expect(written).toEqual(["video-0", "video-1"]);
  });

  it("translates YouTube's 403 quotaExceeded into the declared quota failure", async () => {
    stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () =>
          json(
            {
              error: {
                code: 403,
                message:
                  "The request cannot be completed because you have exceeded your quota.",
                errors: [
                  {
                    domain: "youtube.quota",
                    reason: "quotaExceeded",
                    message: "The request cannot be completed.",
                  },
                ],
              },
            },
            403,
          ),
      },
    ]);

    expect(
      await failure(
        run(
          Stream.runCollect(
            catalog().search(connection(), { text: "Demo Artist" }),
          ),
        ),
      ),
    ).toMatchObject({
      _tag: "ServiceQuotaExhausted",
      resetsAtMs: nextPacificMidnightMs(clock),
    });
  });

  it("charges each call its documented unit cost", async () => {
    const search = recordingLimiter();
    const list = recordingLimiter();
    const insert = recordingLimiter();

    stubFetch([
      {
        path: "/youtube/v3/search",
        handler: () => json({ items: [], nextPageToken: null }),
      },
    ]);
    await collect(
      Option.getOrThrow(service(search.stub).catalog).search(connection(), {
        text: "Demo Artist",
      }),
    );

    stubFetch([
      {
        path: "/youtube/v3/playlists",
        handler: () => json({ items: [], nextPageToken: null }),
      },
    ]);
    await collect(
      Option.getOrThrow(service(list.stub).libraryRead).playlists(connection()),
    );

    stubFetch([
      {
        method: "POST",
        path: "/youtube/v3/playlistItems",
        handler: () => json({ id: "item" }, 201),
      },
    ]);
    await run(
      Option.getOrThrow(service(insert.stub).libraryWrite).addToPlaylist(
        connection(),
        "playlist-1",
        [youtubeTrack(0)],
      ),
    );

    expect(search.requests).toEqual([{ cost: 100, priority: "bulk" }]);
    expect(list.requests).toEqual([{ cost: 1, priority: "sync" }]);
    expect(insert.requests).toEqual([{ cost: 50, priority: "bulk" }]);
  });
});

describe("errors", () => {
  it("maps a rejected token to ServiceUnauthorized", async () => {
    stubFetch([
      {
        path: "/youtube/v3/playlists",
        handler: () => new Response("denied", { status: 401 }),
      },
    ]);

    expect(
      await failure(
        run(
          Stream.runCollect(library().playlists(connection())),
        ),
      ),
    ).toMatchObject({ _tag: "ServiceUnauthorized" });
  });

  it("waits out a 429 through the limiter", async () => {
    let calls = 0;
    stubFetch([
      {
        path: "/youtube/v3/playlists",
        handler: () => {
          calls += 1;

          return calls === 1
            ? new Response("slow down", {
                status: 429,
                headers: { "Retry-After": "0" },
              })
            : json({ items: [playlist(0)], nextPageToken: null });
        },
      },
    ]);

    const pages = await collect(
      Option.getOrThrow(
        service(limiter(), { ...noWaiting, maxAttempts: 2 }).libraryRead,
      ).playlists(connection()),
    );

    expect(calls).toBe(2);
    expect(pages.flatMap((page) => page)).toHaveLength(1);
  });
});
