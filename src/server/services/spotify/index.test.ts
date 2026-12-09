import { Effect, Option, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AcquireRequest, AcquireResult } from "../../limiter/bucket";
import type {
  LimiterNamespace,
  LimiterStub,
  UpstreamOptions,
} from "../../limiter/client";
import type { ReportReply } from "../../limiter/protocol";
import type { ServiceConnection } from "../MusicService";
import type { AlbumRef, ArtistRef, TrackRef } from "../model";
import { CAPABILITIES } from "../capabilities";
import { clearSpotifyCaches, createSpotifyService } from "./index";
import type { TokenResponse, Track as SpotifyTrack } from "./schemas";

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
  options: { upstream?: UpstreamOptions } = {},
  stub: LimiterStub = limiter(),
) =>
  createSpotifyService(
    {
      SPOTIFY_CLIENT_ID: "client-id",
      SPOTIFY_CLIENT_SECRET: "client-secret",
      UPSTREAM_LIMITER: namespaceOf(stub),
    },
    { now: () => clock, upstream: options.upstream ?? noWaiting },
  );

const top = () =>
  Option.getOrThrow(Option.map(service().top, (part) => part.top));

const library = () =>
  Option.getOrThrow(Option.map(service().libraryRead, (part) => part));

const writer = () => Option.getOrThrow(service().libraryWrite);

const catalog = () => Option.getOrThrow(service().catalog);

const albumByUpc = () =>
  Option.getOrThrow(Option.fromNullishOr(catalog().albumByUpc));

const albumSearch = () =>
  Option.getOrThrow(Option.fromNullishOr(catalog().albumSearch));

const artistSearch = (spotify = service()) =>
  Option.getOrThrow(
    Option.fromNullishOr(Option.getOrThrow(spotify.catalog).artistSearch),
  );

const artistImages = (spotify = service()) =>
  Option.getOrThrow(
    Option.fromNullishOr(Option.getOrThrow(spotify.catalog).artistImagesById),
  );

/** The one library-save route, recorded so a test can read its batches. */
const libraryPut = (): Call[] =>
  stubFetch([
    {
      method: "PUT",
      path: "/v1/me/library",
      handler: () => new Response(null, { status: 204 }),
    },
  ]);

interface CreatedPlaylistBody {
  readonly name: string;
  readonly public: boolean;
  readonly collaborative: boolean;
  readonly description?: string;
}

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
 * Routes every request through a hand-written Spotify stub and records what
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
          (candidate.method === undefined ||
            candidate.method === request.method) &&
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
  externalUserId: "cdp-demo",
  accessToken: "access-token",
  scopes: [],
  ...overrides,
});

const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(effect);

const collect = <A, E>(
  stream: Stream.Stream<A, E, never>,
): Promise<ReadonlyArray<A>> => Effect.runPromise(Stream.runCollect(stream));

const failure = async (
  promise: Promise<unknown>,
): Promise<{ _tag: string; scopes?: readonly string[] }> => {
  const error = await promise.then(
    () => {
      throw new Error("Expected the effect to fail");
    },
    (reason: unknown) => reason,
  );

  return error as { _tag: string; scopes?: readonly string[] };
};

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status });

const image = (suffix: string) => ({ url: `https://img.test/${suffix}` });

const artist = (index: number) => ({
  id: `artist-${index}`,
  name: `Demo Artist ${index}`,
  images: [image(`artist-${index}`)],
  external_urls: { spotify: `https://open.spotify.com/artist/artist-${index}` },
});

const album = (index: number) => ({
  id: `album-${index}`,
  name: `Demo Album ${index}`,
  images: [image(`album-${index}`)],
  external_urls: { spotify: `https://open.spotify.com/album/album-${index}` },
  artists: [artist(index)],
});

const track = (index: number, overrides: Partial<SpotifyTrack> = {}) => ({
  id: `track-${index}`,
  name: `Demo Track ${index}`,
  duration_ms: 210_000 + index * 1_000,
  uri: `spotify:track:track-${index}`,
  is_local: false,
  external_urls: {
    spotify: `https://open.spotify.com/track/track-${index}`,
  },
  external_ids: { isrc: `USRC1760783${index}` },
  album: album(index % 3),
  artists: [artist(index % 3)],
  ...overrides,
});

/** Minimal normalised refs for the write batches; the ids are all that matters. */
const spotifyTrack = (index: number): TrackRef => ({
  service: "spotify",
  id: `track-${index}`,
  isrc: null,
  title: `Demo Track ${index}`,
  artists: ["Demo Artist"],
  album: "Demo Album",
  durationMs: 200_000,
  imageUrl: null,
  url: null,
});

const spotifyAlbum = (index: number): AlbumRef => ({
  service: "spotify",
  id: `album-${index}`,
  upc: null,
  title: `Demo Album ${index}`,
  artists: ["Demo Artist"],
  imageUrl: null,
  url: null,
});

const spotifyArtist = (index: number): ArtistRef => ({
  service: "spotify",
  id: `artist-${index}`,
  name: `Demo Artist ${index}`,
  imageUrl: null,
  url: null,
});

const demoProfile = {
  id: "cdp-demo",
  display_name: "Demo listener",
  email: "demo@example.com",
  images: [image("avatar")],
  uri: "spotify:user:cdp-demo",
  external_urls: { spotify: "https://open.spotify.com/user/cdp-demo" },
  followers: { total: 1_234 },
};

const tokenResponse = (overrides: Partial<TokenResponse> = {}) => ({
  access_token: "fresh-access-token",
  token_type: "Bearer",
  expires_in: 3_600,
  refresh_token: "fresh-refresh-token",
  scope: "user-read-email user-top-read",
  ...overrides,
});

const play = (playedAt: string, index: number) => ({
  played_at: playedAt,
  track: track(index),
});

beforeEach(() => clearSpotifyCaches());

afterEach(() => {
  vi.unstubAllGlobals();
  clearSpotifyCaches();
});

describe("auth", () => {
  it("advertises the read and write scopes from the spec", () => {
    const spotify = service();

    expect(spotify.auth.supportsPkce).toBe(false);
    expect(spotify.auth.scopes.read).toEqual(
      expect.arrayContaining([
        "user-read-email",
        "user-read-private",
        "user-read-recently-played",
        "user-top-read",
        "user-read-currently-playing",
        "playlist-read-private",
        "playlist-read-collaborative",
        "user-library-read",
        "user-follow-read",
      ]),
    );
    expect(spotify.auth.scopes.write).toEqual(
      expect.arrayContaining([
        "playlist-modify-private",
        "playlist-modify-public",
        "user-library-modify",
        "user-follow-modify",
        "ugc-image-upload",
      ]),
    );
  });

  it("builds the authorize URL with the state, redirect and scopes", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-1",
        redirectUri: "https://spotistats.test/api/auth/spotify/callback",
        scopes: ["user-read-email", "user-top-read"],
        forceConsent: true,
      }),
    );

    expect(url.origin).toBe("https://accounts.spotify.com");
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://spotistats.test/api/auth/spotify/callback",
    );
    expect(url.searchParams.get("scope")).toBe(
      "user-read-email user-top-read",
    );
    expect(url.searchParams.get("show_dialog")).toBe("true");
  });

  it("exchanges a code with the application's Basic credentials", async () => {
    let body = "";
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: async (_url, request) => {
          body = await request.text();

          return json(tokenResponse());
        },
      },
    ]);

    const tokens = await run(
      service().auth.exchangeCode({
        code: "code-1",
        redirectUri: "https://spotistats.test/api/auth/spotify/callback",
      }),
    );

    const params = new URLSearchParams(body);

    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code")).toBe("code-1");
    expect(params.get("redirect_uri")).toBe(
      "https://spotistats.test/api/auth/spotify/callback",
    );
    expect(tokens).toEqual({
      accessToken: "fresh-access-token",
      refreshToken: "fresh-refresh-token",
      expiresInMs: 3_600_000,
      scopes: ["user-read-email", "user-top-read"],
    });
  });

  it("sends the Basic authorization header to the token endpoint", async () => {
    let authorization: string | null = null;
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: (_url, request) => {
          authorization = request.headers.get("authorization");

          return json(tokenResponse());
        },
      },
    ]);

    await run(
      service().auth.exchangeCode({
        code: "code-1",
        redirectUri: "https://spotistats.test/callback",
      }),
    );

    expect(authorization).toBe(
      `Basic ${btoa("client-id:client-secret")}`,
    );
  });

  it("refreshes a token and keeps a rotated refresh token", async () => {
    let body = "";
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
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
        externalUserId: "cdp-demo",
      }),
    );

    expect(new URLSearchParams(body).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(body).get("refresh_token")).toBe("old-refresh");
    expect(tokens.accessToken).toBe("rotated-access");
    expect(tokens.refreshToken).toBe("rotated-refresh");
  });

  it("keeps a rejected application secret as a transient failure", async () => {
    // `invalid_client` is the app's own credentials, not the user's grant: a
    // reconnect cannot fix it and every connection would be asked to try.
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json({ error: "invalid_client" }, 400),
      },
    ]);

    const error = await failure(
      run(
        service().auth.refresh({
          refreshToken: "old-refresh",
          externalUserId: "cdp-demo",
        }),
      ),
    );

    expect(error._tag).toBe("ServiceUpstreamError");
  });

  it("reads a 401 token rejection before blaming the user", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json({ error: "invalid_client" }, 401),
      },
    ]);

    const error = await failure(
      run(
        service().auth.refresh({
          refreshToken: "old-refresh",
          externalUserId: "cdp-demo",
        }),
      ),
    );

    expect(error._tag).toBe("ServiceUpstreamError");
  });

  it("treats invalid_token as a dead authorization too", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json({ error: "invalid_token" }, 400),
      },
    ]);

    expect(
      await failure(
        run(
          service().auth.refresh({
            refreshToken: "expired",
            externalUserId: "cdp-demo",
          }),
        ),
      ),
    ).toMatchObject({ _tag: "ServiceUnauthorized" });
  });

  it("treats a rejected grant as a dead authorization", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json({ error: "invalid_grant" }, 400),
      },
    ]);

    const error = await failure(
      run(
        service().auth.refresh({
          refreshToken: "old-refresh",
          externalUserId: "cdp-demo",
        }),
      ),
    );

    expect(error._tag).toBe("ServiceUnauthorized");
  });

  it("accepts a refresh response that omits the scope list", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json(tokenResponse({ scope: undefined })),
      },
    ]);

    const tokens = await run(
      service().auth.refresh({
        refreshToken: "refresh-token",
        externalUserId: "cdp-demo",
      }),
    );

    expect(tokens.scopes).toEqual([]);
    expect(tokens.accessToken).toBe("fresh-access-token");
  });

  it("reports invalid_grant as an authorization failure, not an outage", async () => {
    stubFetch([
      {
        method: "POST",
        path: "/api/token",
        handler: () => json({ error: "invalid_grant" }, 400),
      },
    ]);

    expect(
      await failure(
        run(
          service().auth.refresh({
            refreshToken: "expired",
            externalUserId: "cdp-demo",
          }),
        ),
      ),
    ).toMatchObject({ _tag: "ServiceUnauthorized", service: "spotify" });
  });

  it("maps the profile to a service identity", async () => {
    stubFetch([
      {
        path: "/v1/me",
        handler: () => json({ ...demoProfile, email: null, images: [] }),
      },
    ]);

    await expect(run(service().auth.identity("access-token"))).resolves.toEqual({
      externalUserId: "cdp-demo",
      displayName: "Demo listener",
      email: null,
      emailVerified: false,
      avatarUrl: null,
    });
  });

  it("treats a non-empty Spotify email as verified", async () => {
    stubFetch([
      {
        path: "/v1/me",
        handler: () => json(demoProfile),
      },
    ]);

    await expect(run(service().auth.identity("access-token"))).resolves.toMatchObject({
      email: "demo@example.com",
      emailVerified: true,
    });
  });

  it("does not verify a blank Spotify email", async () => {
    stubFetch([
      {
        path: "/v1/me",
        handler: () => json({ ...demoProfile, email: "   " }),
      },
    ]);

    await expect(run(service().auth.identity("access-token"))).resolves.toMatchObject({
      email: "   ",
      emailVerified: false,
    });
  });
});

describe("history", () => {
  it("normalises a finished play to its start time", async () => {
    stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: () =>
          json({
            items: [
              play("2026-01-02T03:04:05.000Z", 0),
              play("2026-01-02T03:00:00.000Z", 1),
            ],
            next: null,
          }),
      },
    ]);

    const pages = await collect(
      service().history.pipe(
        Option.map((history) => history.fetchSince(connection(), null)),
        Option.getOrThrow,
      ),
    );

    expect(pages).toHaveLength(1);
    expect(pages[0]?.plays[0]).toMatchObject({
      sourcePlayId: "track-0:1767323045000",
      playedAtMs: 1767323045000 - 210_000,
      precision: "exact",
    });
    expect(pages[0]?.plays[0]?.track).toMatchObject({
      service: "spotify",
      id: "track-0",
      title: "Demo Track 0",
      artists: ["Demo Artist 0"],
      artistRefs: [
        {
          service: "spotify",
          id: "artist-0",
          name: "Demo Artist 0",
          imageUrl: "https://img.test/artist-0",
          url: "https://open.spotify.com/artist/artist-0",
        },
      ],
      album: "Demo Album 0",
      durationMs: 210_000,
    });
    // The cursor is the newest played_at, not the normalised start time.
    expect(pages[0]?.nextCursor).toBe("1767323045000");
  });

  it("sends the cursor as after and follows forward pages", async () => {
    stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: (url) => {
          if (url.searchParams.get("after") === null) {
            throw new Error("expected the after cursor");
          }

          if (url.searchParams.get("offset") === "1") {
            return json({
              items: [play("2026-01-02T03:10:00.000Z", 2)],
              next: null,
            });
          }

          return json({
            items: [play("2026-01-02T03:05:00.000Z", 0)],
            next: "https://api.spotify.com/v1/me/player/recently-played?limit=50&after=1767307450000&offset=1",
          });
        },
      },
    ]);

    const pages = await collect(
      service().history.pipe(
        Option.map((history) => history.fetchSince(connection(), "1767307450000")),
        Option.getOrThrow,
      ),
    );

    expect(pages).toHaveLength(2);
    expect(pages[0]?.plays).toHaveLength(1);
    expect(pages[1]?.plays).toHaveLength(1);
    expect(pages[1]?.nextCursor).toBe("1767323400000");
  });

  it("reports the newest play as the cursor on every page", async () => {
    // Spotify pages newest to oldest, so the last page holds the oldest plays.
    // A cursor taken from that page would move backwards and the next sync
    // would re-read the whole window.
    stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: (url) =>
          url.searchParams.get("offset") === "1"
            ? json({
                items: [play("2026-01-02T03:00:00.000Z", 1)],
                next: null,
              })
            : json({
                items: [play("2026-01-02T03:10:00.000Z", 0)],
                next: "https://api.spotify.com/v1/me/player/recently-played?limit=50&after=1767307450000&offset=1",
              }),
      },
    ]);

    const pages = await collect(
      service().history.pipe(
        Option.map((history) =>
          history.fetchSince(connection(), "1767307450000"),
        ),
        Option.getOrThrow,
      ),
    );

    const newest = String(Date.parse("2026-01-02T03:10:00.000Z"));

    expect(pages).toHaveLength(2);
    expect(pages.map((page) => page.nextCursor)).toEqual([newest, newest]);
  });

  it("does not follow a page link to another host", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: () =>
          json({
            items: [play("2026-01-02T03:10:00.000Z", 0)],
            next: "https://evil.test/v1/me/player/recently-played?offset=1",
          }),
      },
    ]);

    const pages = await collect(
      service().history.pipe(
        Option.map((history) =>
          history.fetchSince(connection(), "1767307450000"),
        ),
        Option.getOrThrow,
      ),
    );

    expect(pages).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("does not page backwards without a cursor", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: () =>
          json({
            items: [play("2026-01-02T03:05:00.000Z", 0)],
            next: "https://api.spotify.com/v1/me/player/recently-played?offset=1",
          }),
      },
    ]);

    const pages = await collect(
      service().history.pipe(
        Option.map((history) => history.fetchSince(connection(), null)),
        Option.getOrThrow,
      ),
    );

    expect(pages).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("maps a rejected token to ServiceUnauthorized", async () => {
    stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: () => new Response("denied", { status: 401 }),
      },
    ]);

    await expect(
      failure(
        run(
          service().history.pipe(
            Option.map((history) =>
              Stream.runCollect(history.fetchSince(connection(), null)),
            ),
            Option.getOrThrow,
          ),
        ),
      ),
    ).resolves.toMatchObject({ _tag: "ServiceUnauthorized" });
  });

  it("waits out a 429 through the limiter", async () => {
    let calls = 0;
    stubFetch([
      {
        path: "/v1/me/player/recently-played",
        handler: () => {
          calls += 1;

          return calls === 1
            ? new Response("slow down", {
                status: 429,
                headers: { "Retry-After": "0" },
              })
            : json({
                items: [play("2026-01-02T03:05:00.000Z", 0)],
                next: null,
              });
        },
      },
    ]);

    const pages = await collect(
      service({ upstream: { ...noWaiting, maxAttempts: 2 } }).history.pipe(
        Option.map((history) => history.fetchSince(connection(), null)),
        Option.getOrThrow,
      ),
    );

    expect(pages).toHaveLength(1);
    expect(calls).toBe(2);
  });
});

describe("now playing", () => {
  it("maps the current track", async () => {
    stubFetch([
      {
        path: "/v1/me/player/currently-playing",
        handler: () =>
          json({
            is_playing: true,
            currently_playing_type: "track",
            progress_ms: 42_000,
            item: track(0),
          }),
      },
    ]);

    const value = await run(
      service().nowPlaying.pipe(
        Option.map((nowPlaying) => nowPlaying.nowPlaying(connection())),
        Option.getOrThrow,
      ),
    );

    expect(Option.isSome(value)).toBe(true);
    expect(Option.getOrThrow(value)).toMatchObject({
      track: { id: "track-0", title: "Demo Track 0" },
      progressMs: 42_000,
      isPlaying: true,
    });
  });

  it("returns nothing for a 204", async () => {
    stubFetch([
      {
        path: "/v1/me/player/currently-playing",
        handler: () => new Response(null, { status: 204 }),
      },
    ]);

    const value = await run(
      service().nowPlaying.pipe(
        Option.map((nowPlaying) => nowPlaying.nowPlaying(connection())),
        Option.getOrThrow,
      ),
    );

    expect(Option.isNone(value)).toBe(true);
  });

  it("reuses an answer for ten seconds per identity", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/player/currently-playing",
        handler: () =>
          json({
            is_playing: false,
            currently_playing_type: "track",
            item: track(0),
          }),
      },
    ]);
    const spotify = service();
    const source = Option.getOrThrow(
      Option.map(spotify.nowPlaying, (part) => part.nowPlaying),
    );

    await run(source(connection()));
    clock += 9_999;
    await run(source(connection()));

    expect(calls).toHaveLength(1);

    clock += 2;
    await run(source(connection()));

    expect(calls).toHaveLength(2);
  });

  it("ignores a podcast episode", async () => {
    stubFetch([
      {
        path: "/v1/me/player/currently-playing",
        handler: () =>
          json({
            is_playing: true,
            currently_playing_type: "episode",
            item: { id: "episode-1", name: "An episode" },
          }),
      },
    ]);

    const value = await run(
      service().nowPlaying.pipe(
        Option.map((nowPlaying) => nowPlaying.nowPlaying(connection())),
        Option.getOrThrow,
      ),
    );

    expect(Option.isNone(value)).toBe(true);
  });
});

describe("top lists", () => {
  it("maps top tracks and the range", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/top/tracks",
        handler: () =>
          json({
            items: [track(0), track(1)],
            total: 2,
            limit: 10,
            offset: 0,
          }),
      },
    ]);

    const pages = await collect(
      top()(connection(), {
        kind: "tracks",
        range: "6months",
        limit: 10,
      }),
    );

    expect(calls[0]?.url.searchParams.get("time_range")).toBe("medium_term");
    expect(calls[0]?.url.searchParams.get("limit")).toBe("10");
    expect(pages).toHaveLength(1);
    expect(pages[0]?.nextOffset).toBeNull();
    expect(pages[0]?.items[0]).toMatchObject({
      kind: "track",
      track: { id: "track-0" },
    });
  });

  it("requests one page of at most 50 and reports where the next one starts", async () => {
    const requests: string[] = [];
    stubFetch([
      {
        path: "/v1/me/top/tracks",
        handler: (url) => {
          const limit = Number(url.searchParams.get("limit"));
          const offset = Number(url.searchParams.get("offset") ?? 0);

          requests.push(`${offset}:${limit}`);

          return json({
            items: Array.from({ length: limit }, (_, index) =>
              track(offset + index),
            ),
            total: 60,
            limit,
            offset,
          });
        },
      },
    ]);

    const pages = await collect(
      top()(connection(), { kind: "tracks", range: "alltime", limit: 60 }),
    );

    // `limit` is the page size: 60 does not fetch 60 rows in one request, and
    // it does not mean the ranking is over after 50 either.
    expect(requests).toEqual(["0:50"]);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.items).toHaveLength(50);
    expect(pages[0]?.nextOffset).toBe(50);
  });

  it("reports more pages when the ranking total exceeds the page", async () => {
    stubFetch([
      {
        path: "/v1/me/top/tracks",
        handler: (url) => {
          const limit = Number(url.searchParams.get("limit"));
          const offset = Number(url.searchParams.get("offset") ?? 0);

          return json({
            items: Array.from({ length: limit }, (_, index) =>
              track(offset + index),
            ),
            total: 100,
            limit,
            offset,
          });
        },
      },
    ]);

    const pages = await collect(
      top()(connection(), { kind: "tracks", range: "4weeks", limit: 12 }),
    );

    expect(pages).toHaveLength(1);
    expect(pages[0]?.items).toHaveLength(12);
    expect(pages[0]?.nextOffset).toBe(12);
  });

  it("maps top artists", async () => {
    stubFetch([
      {
        path: "/v1/me/top/artists",
        handler: () =>
          json({ items: [artist(0)], total: 1, limit: 10, offset: 0 }),
      },
    ]);

    const pages = await collect(
      top()(connection(), { kind: "artists", range: "4weeks", limit: 10 }),
    );

    expect(pages[0]?.items[0]).toMatchObject({
      kind: "artist",
      artist: { id: "artist-0", name: "Demo Artist 0" },
    });
  });

  it("derives albums from top tracks without duplicates", async () => {
    const first = track(0);
    const sameAlbum = track(1, { album: first.album });

    stubFetch([
      {
        path: "/v1/me/top/tracks",
        handler: () =>
          json({
            items: [first, sameAlbum, track(2)],
            total: 3,
            limit: 10,
            offset: 0,
          }),
      },
    ]);

    const pages = await collect(
      top()(connection(), { kind: "albums", range: "4weeks", limit: 10 }),
    );

    expect(pages[0]?.items).toHaveLength(2);
    expect(pages[0]?.items[0]).toMatchObject({
      kind: "album",
      album: { id: "album-0" },
    });
  });

  it("returns nothing for a zero limit", async () => {
    expect(
      await collect(
        top()(connection(), { kind: "tracks", range: "4weeks", limit: 0 }),
      ),
    ).toEqual([]);
  });
});

describe("library reads", () => {
  it("maps playlists and follows offset pagination", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/playlists",
        handler: (url) => {
          const offset = Number(url.searchParams.get("offset") ?? 0);

          return offset === 0
            ? json({
                items: [
                  {
                    id: "playlist-1",
                    name: "Demo Playlist 1",
                    description: "Mine",
                    public: true,
                    collaborative: false,
                    owner: { id: "cdp-demo", display_name: "Demo listener" },
                    // The February 2026 migration moved this count to `items`.
                    items: { total: 12 },
                    images: [image("playlist-1")],
                    external_urls: {
                      spotify: "https://open.spotify.com/playlist/playlist-1",
                    },
                  },
                ],
                next: "https://api.spotify.com/v1/me/playlists?limit=50&offset=1",
                total: 2,
                limit: 50,
                offset: 0,
              })
            : json({
                items: [
                  {
                    id: "playlist-2",
                    name: "Demo Playlist 2",
                    owner: { id: "someone-else" },
                    collaborative: false,
                    tracks: { total: 3 },
                    images: [],
                    external_urls: {
                      spotify: "https://open.spotify.com/playlist/playlist-2",
                    },
                  },
                  {
                    id: "playlist-3",
                    name: "Demo Playlist 3",
                    owner: { id: "someone-else" },
                    collaborative: true,
                    tracks: { total: 4 },
                    images: [],
                    external_urls: {
                      spotify: "https://open.spotify.com/playlist/playlist-3",
                    },
                  },
                ],
                next: null,
                total: 3,
                limit: 50,
                offset: 1,
              });
        },
      },
    ]);

    const pages = await collect(library().playlists(connection()));
    const playlists = pages.flatMap((page) => page);

    expect(calls).toHaveLength(2);
    // A followed playlist drops out: Spotify no longer returns its contents,
    // so offering it as a transfer source would fail on its first item. A
    // collaborative one stays because its items are readable.
    expect(playlists).toHaveLength(2);
    expect(playlists[0]).toMatchObject({
      id: "playlist-1",
      ownedByUser: true,
      trackCount: 12,
      description: "Mine",
    });
    expect(playlists[1]).toMatchObject({
      id: "playlist-3",
      ownedByUser: false,
      collaborative: true,
      // The old `tracks.total` shape still maps until Spotify drops it.
      trackCount: 4,
    });
  });

  it("does not follow a playlist page link to another host", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/playlists",
        handler: () =>
          json({
            items: [
              {
                id: "playlist-1",
                name: "Demo Playlist 1",
                owner: { id: "cdp-demo" },
                collaborative: false,
                items: { total: 12 },
                images: [],
              },
            ],
            next: "https://evil.test/v1/me/playlists?offset=1",
            total: 2,
            limit: 50,
            offset: 0,
          }),
      },
    ]);

    const pages = await collect(library().playlists(connection()));

    expect(pages.flat()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("reads playlist items through /items and skips non-tracks", async () => {
    const calls = stubFetch([
      {
        path: "/v1/playlists/playlist-9/items",
        handler: () =>
          json({
            items: [
              { added_at: "2026-01-01T00:00:00Z", item: track(0) },
              {
                added_at: "2026-01-02T00:00:00Z",
                track: track(1, { is_local: true }),
              },
              {
                added_at: null,
                item: { id: "episode-1", type: "episode", name: "Episode" },
              },
              { added_at: null, item: null },
            ],
            next: null,
            total: 4,
            limit: 50,
            offset: 0,
          }),
      },
    ]);

    const pages = await collect(
      library().playlistItems(connection(), "playlist-9"),
    );

    expect(calls[0]?.url.pathname).toBe("/v1/playlists/playlist-9/items");
    expect(pages[0]).toHaveLength(1);
    expect(pages[0]?.[0]).toMatchObject({
      addedAt: "2026-01-01T00:00:00Z",
      track: { id: "track-0" },
    });
  });

  it("maps liked tracks", async () => {
    stubFetch([
      {
        path: "/v1/me/tracks",
        handler: () =>
          json({
            items: [
              { added_at: "2026-01-01T00:00:00Z", track: track(0) },
            ],
            next: null,
          }),
      },
    ]);

    const pages = await collect(library().likedTracks(connection()));

    expect(pages[0]?.[0]).toMatchObject({
      addedAt: "2026-01-01T00:00:00Z",
      track: { id: "track-0" },
    });
  });

  it("maps saved albums and skips a missing album", async () => {
    stubFetch([
      {
        path: "/v1/me/albums",
        handler: () =>
          json({
            items: [
              { added_at: "2026-01-01T00:00:00Z", album: album(0) },
              { added_at: null, album: null },
            ],
            next: null,
          }),
      },
    ]);

    const pages = await collect(library().savedAlbums(connection()));

    expect(pages[0]).toHaveLength(1);
    expect(pages[0]?.[0]).toMatchObject({
      id: "album-0",
      title: "Demo Album 0",
    });
  });

  it("pages followed artists with the after cursor", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/following",
        handler: (url) =>
          url.searchParams.get("after") === null
            ? json({
                artists: {
                  items: [artist(0)],
                  next: "https://api.spotify.com/v1/me/following?type=artist&limit=50&after=artist-0",
                  cursors: { after: "artist-0" },
                  total: 2,
                },
              })
            : json({
                artists: {
                  items: [artist(1)],
                  next: null,
                  cursors: { after: null },
                  total: 2,
                },
              }),
      },
    ]);

    const pages = await collect(library().followedArtists(connection()));

    expect(calls).toHaveLength(2);
    expect(calls[1]?.url.searchParams.get("after")).toBe("artist-0");
    expect(pages.flatMap((page) => page)).toHaveLength(2);
  });

  it("does not follow a followed-artists link to another host", async () => {
    const calls = stubFetch([
      {
        path: "/v1/me/following",
        handler: () =>
          json({
            artists: {
              items: [artist(0)],
              next: "https://evil.test/v1/me/following?after=artist-0",
              cursors: { after: "artist-0" },
              total: 2,
            },
          }),
      },
    ]);

    const pages = await collect(library().followedArtists(connection()));

    expect(pages.flat()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });
});

describe("library writes", () => {
  it("creates a playlist", async () => {
    let body: CreatedPlaylistBody | null = null;
    stubFetch([
      {
        method: "POST",
        path: "/v1/me/playlists",
        handler: async (_url, request) => {
          body = await request.json<CreatedPlaylistBody>();

          return json(
            {
              id: "created-playlist",
              name: "Transferred",
              public: false,
              collaborative: false,
              owner: { id: "cdp-demo" },
              tracks: { total: 0 },
              images: [],
              external_urls: {
                spotify: "https://open.spotify.com/playlist/created-playlist",
              },
            },
            201,
          );
        },
      },
    ]);

    const created = await run(
      writer().createPlaylist(connection(), {
        name: "Transferred",
        description: "From Last.fm",
        public: false,
      }),
    );

    expect(body).toEqual({
      name: "Transferred",
      public: false,
      collaborative: false,
      description: "From Last.fm",
    });
    expect(created).toMatchObject({
      id: "created-playlist",
      ownedByUser: true,
      trackCount: 0,
    });
  });

  it("adds playlist items in batches of 100, in order", async () => {
    const bodies: Array<{ uris: string[] }> = [];
    stubFetch([
      {
        method: "POST",
        path: "/v1/playlists/playlist-1/items",
        handler: async (_url, request) => {
          bodies.push(await request.json<{ uris: string[] }>());

          return new Response(null, { status: 201 });
        },
      },
    ]);
    const tracks = Array.from({ length: 101 }, (_, index) =>
      spotifyTrack(index),
    );

    await run(writer().addToPlaylist(connection(), "playlist-1", tracks));

    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.uris).toHaveLength(100);
    expect(bodies[0]?.uris[0]).toBe("spotify:track:track-0");
    expect(bodies[1]?.uris).toEqual(["spotify:track:track-100"]);
  });

  it("saves liked tracks through PUT /me/library in batches of 40", async () => {
    const calls = libraryPut();
    const tracks = Array.from({ length: 41 }, (_, index) =>
      spotifyTrack(index),
    );

    await run(writer().likeTracks(connection(), tracks));

    const first = calls[0]?.url.searchParams.get("uris")?.split(",") ?? [];
    const second = calls[1]?.url.searchParams.get("uris")?.split(",") ?? [];

    expect(calls).toHaveLength(2);
    expect(first).toHaveLength(40);
    expect(first[0]).toBe("spotify:track:track-0");
    expect(second).toEqual(["spotify:track:track-40"]);
  });

  it("saves albums through PUT /me/library in batches of 40", async () => {
    const calls = libraryPut();
    const albums = Array.from({ length: 41 }, (_, index) =>
      spotifyAlbum(index),
    );

    await run(writer().saveAlbums(connection(), albums));

    const first = calls[0]?.url.searchParams.get("uris")?.split(",") ?? [];
    const second = calls[1]?.url.searchParams.get("uris")?.split(",") ?? [];

    expect(calls).toHaveLength(2);
    expect(first[0]).toBe("spotify:album:album-0");
    expect(second).toEqual(["spotify:album:album-40"]);
  });

  it("follows artists through PUT /me/library in batches of 40", async () => {
    const calls = stubFetch([
      {
        method: "PUT",
        path: "/v1/me/library",
        handler: () => new Response(null, { status: 204 }),
      },
    ]);
    const artists = Array.from({ length: 51 }, (_, index) =>
      spotifyArtist(index),
    );

    await run(writer().followArtists(connection(), artists));

    const batches = calls.map(
      (call) => call.url.searchParams.get("uris")?.split(",") ?? [],
    );

    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(40);
    expect(batches[0]?.[0]).toBe("spotify:artist:artist-0");
    expect(batches[0]?.[39]).toBe("spotify:artist:artist-39");
    expect(batches[1]).toEqual(
      Array.from({ length: 11 }, (_, index) => `spotify:artist:artist-${40 + index}`),
    );
  });
});

describe("catalog", () => {
  it("looks a track up by ISRC", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({ tracks: { items: [track(0)], limit: 1, offset: 0, total: 1 } }),
      },
    ]);

    const found = await run(catalog().byIsrc(connection(), "USRC17607839"));

    expect(calls[0]?.url.searchParams.get("type")).toBe("track");
    expect(calls[0]?.url.searchParams.get("limit")).toBe("1");
    expect(calls[0]?.url.searchParams.get("q")).toBe("isrc:USRC17607839");
    expect(Option.getOrThrow(found)).toMatchObject({
      id: "track-0",
      isrc: "USRC17607830",
    });
  });

  it("defaults a read's scope failure to the service's read scopes", async () => {
    stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          new Response("Insufficient client scope: user-top-read", {
            status: 403,
          }),
      },
    ]);

    const error = await failure(
      run(Stream.runCollect(catalog().search(connection(), { text: "demo" }))),
    );

    // A call that does not name its own scopes (a catalog search) must not
    // send the user through an incremental consent with an empty list.
    expect(error._tag).toBe("ServiceScopeMissing");
    expect(error.scopes).toEqual(
      expect.arrayContaining(["user-top-read", "user-library-read"]),
    );
  });

  it("returns nothing for an empty ISRC without a request", async () => {
    const calls = stubFetch([]);

    const found = await run(catalog().byIsrc(connection(), "  "));

    expect(Option.isNone(found)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("searches by free text with the default limit", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({
            tracks: { items: [track(0), track(1)], limit: 10, offset: 0, total: 2 },
          }),
      },
    ]);

    const pages = await collect(
      catalog().search(connection(), { text: "Demo Artist Demo Track" }),
    );

    expect(calls[0]?.url.searchParams.get("q")).toBe(
      "Demo Artist Demo Track",
    );
    expect(calls[0]?.url.searchParams.get("limit")).toBe("10");
    expect(pages).toHaveLength(1);
    expect(pages[0]).toHaveLength(2);
  });

  it("looks an album up by UPC for a saved-albums transfer", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({
            albums: { items: [album(0)], limit: 1, offset: 0, total: 1 },
          }),
      },
    ]);

    const found = await run(albumByUpc()(connection(), "00602537867909"));

    expect(calls[0]?.url.searchParams.get("type")).toBe("album");
    expect(calls[0]?.url.searchParams.get("q")).toBe(
      "upc:00602537867909",
    );
    expect(Option.getOrThrow(found)).toMatchObject({ id: "album-0" });
  });

  it("finds an album by its exact title and artist", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({
            albums: { items: [album(0), album(1)], limit: 5, offset: 0, total: 2 },
          }),
      },
    ]);

    const found = await run(
      albumSearch()(connection(), {
        title: "Demo Album 0",
        artist: "Demo Artist 0",
      }),
    );

    expect(calls[0]?.url.searchParams.get("q")).toBe(
      "album:Demo Album 0 artist:Demo Artist 0",
    );
    expect(Option.getOrThrow(found)).toMatchObject({ id: "album-0" });
  });

  it("refuses a different album title rather than guessing", async () => {
    stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({
            albums: { items: [album(1)], limit: 5, offset: 0, total: 1 },
          }),
      },
    ]);

    const found = await run(
      albumSearch()(connection(), {
        title: "Demo Album 0",
        artist: "Demo Artist 0",
      }),
    );

    expect(Option.isNone(found)).toBe(true);
  });

  it("finds a followed artist by its exact name", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () =>
          json({
            artists: { items: [artist(0)], limit: 5, offset: 0, total: 1 },
          }),
      },
    ]);
    const recording = recordingLimiter();
    const found = await run(
      artistSearch(service({}, recording.stub))(connection(), "Demo Artist 0"),
    );

    expect(calls[0]?.url.searchParams.get("type")).toBe("artist");
    expect(Option.getOrThrow(found)).toMatchObject({ id: "artist-0" });
    expect(recording.requests[0]?.priority).toBe("bulk");
  });

  it("caps a search at Spotify's February 2026 maximum of 10", async () => {
    const calls = stubFetch([
      {
        path: "/v1/search",
        handler: () => json({ tracks: { items: [], limit: 10, offset: 0, total: 0 } }),
      },
    ]);

    await collect(
      catalog().search(connection(), { text: "anything", limit: 500 }),
    );

    expect(calls[0]?.url.searchParams.get("limit")).toBe("10");
  });

  it("loads artist portraits in batches of 50 and skips what Spotify omits", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => `artist-${index}`);
    const calls = stubFetch([
      {
        path: "/v1/artists",
        handler: (url) => {
          const requested = (url.searchParams.get("ids") ?? "")
            .split(",")
            .filter((id) => id !== "");

          return json({
            artists: requested.map((id, index) => {
              // Spotify keeps request order and uses `null` for an id it no
              // longer knows; an object without an id is not echoed either.
              if (id === "artist-3") return null;
              if (id === "artist-4") return { ...artist(index), id: null };

              return {
                ...artist(index),
                id,
                images: [image(id)],
              };
            }),
          });
        },
      },
    ]);
    const recording = recordingLimiter();

    const found = await run(
      artistImages(service({}, recording.stub))(connection(), ids),
    );

    expect(calls).toHaveLength(2);
    expect(
      calls[0]?.url.searchParams.get("ids")?.split(","),
    ).toHaveLength(50);
    expect(
      calls[1]?.url.searchParams.get("ids")?.split(","),
    ).toEqual(
      Array.from({ length: 10 }, (_, index) => `artist-${50 + index}`),
    );
    expect(found).toHaveLength(58);
    expect(found.find((portrait) => portrait.id === "artist-3")).toBeUndefined();
    expect(found.find((portrait) => portrait.id === "artist-4")).toBeUndefined();
    expect(found[0]).toEqual({
      id: "artist-0",
      imageUrl: "https://img.test/artist-0",
    });
    // Every batch call is bulk work, not an interactive page view.
    expect(recording.requests).toHaveLength(2);
    expect(recording.requests.every((request) => request.priority === "bulk")).toBe(
      true,
    );
  });

  it("makes no request for an empty or duplicate id list", async () => {
    const empty = stubFetch([]);

    expect(await run(artistImages()(connection(), []))).toEqual([]);
    expect(await run(artistImages()(connection(), ["  ", ""]))).toEqual([]);
    expect(empty).toHaveLength(0);

    const calls = stubFetch([
      {
        path: "/v1/artists",
        handler: (url) =>
          json({
            artists: (url.searchParams.get("ids") ?? "").split(",").map((id) => ({
              ...artist(0),
              id,
            })),
          }),
      },
    ]);

    await run(
      artistImages()(connection(), ["artist-1", "artist-1", " artist-1 "]),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.searchParams.get("ids")).toBe("artist-1");
  });
});

describe("capabilities", () => {
  it("derives the table entry for Spotify", () => {
    expect(service().capabilities).toEqual(CAPABILITIES.spotify);
  });
});
