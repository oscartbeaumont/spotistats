import { Effect, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcquireResult } from "../../limiter/bucket";
import type {
  LimiterNamespace,
  LimiterStub,
  UpstreamOptions,
} from "../../limiter/client";
import type { LibraryReader, LibraryWriter } from "../MusicService";
import type { TrackRef } from "../model";
import { createSoundCloudService } from "./index";

/**
 * The SoundCloud service against a stubbed network.
 *
 * The fixtures follow the current OpenAPI document: URN identifiers, a
 * linked-partitioning envelope, and albums modelled as playlists whose
 * `playlist_type` is `album`.
 */

const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const limiter = (): LimiterStub => ({
  acquire: async (): Promise<AcquireResult> => ({
    kind: "granted",
    grantedAtMs: 0,
  }),
  report429: async () => ({ kind: "reported" }),
});

/** One attempt and no waiting, so an upstream error surfaces immediately. */
const noWaiting: UpstreamOptions = {
  maxAttempts: 1,
  sleep: () => Effect.void,
  random: () => 0,
};

const service = (options: UpstreamOptions = noWaiting) => {
  const namespace: LimiterNamespace = { idFromName: idOf, get: limiter };

  return createSoundCloudService(
    {
      SOUNDCLOUD_CLIENT_ID: "client-id",
      SOUNDCLOUD_CLIENT_SECRET: "client-secret",
      UPSTREAM_LIMITER: namespace,
    },
    { upstream: options },
  );
};

const connection = {
  identityId: "identity-1",
  externalUserId: "soundcloud:users:1",
  accessToken: "access-token",
  scopes: [] as readonly string[],
};

interface UserFixture {
  readonly urn: string | null;
  readonly username: string | null;
  readonly full_name: string | null;
  readonly avatar_url: string | null;
  readonly permalink_url: string | null;
}

const user = (overrides: Partial<UserFixture> = {}): UserFixture => ({
  urn: "soundcloud:users:1",
  username: "ada",
  full_name: "Ada Lovelace",
  avatar_url: "https://img.test/ada.jpg",
  permalink_url: "https://soundcloud.com/ada",
  ...overrides,
});

interface TrackFixture {
  readonly urn: string | null;
  readonly title: string;
  readonly metadata_artist: string | null;
  readonly isrc: string | null;
  readonly publisher_metadata: { readonly isrc: string | null } | null;
  readonly duration: number | null;
  readonly artwork_url: string | null;
  readonly permalink_url: string | null;
  readonly access: string | null;
  readonly user: UserFixture | null;
  readonly liked_at?: string | null;
}

const track = (overrides: Partial<TrackFixture> = {}): TrackFixture => ({
  urn: "soundcloud:tracks:1",
  title: "Midnight City",
  metadata_artist: "M83",
  isrc: "USRC17607839",
  publisher_metadata: null,
  duration: 243000,
  artwork_url: "https://img.test/track.jpg",
  permalink_url: "https://soundcloud.com/m83/midnight-city",
  access: "playable",
  user: user(),
  ...overrides,
});

interface PlaylistFixture {
  readonly urn: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly sharing: string | null;
  readonly playlist_type: string | null;
  readonly track_count: number | null;
  readonly artwork_url: string | null;
  readonly permalink_url: string | null;
  readonly ean: string | null;
  readonly user: UserFixture | null;
  readonly liked_at?: string | null;
}

const playlist = (
  overrides: Partial<PlaylistFixture> = {},
): PlaylistFixture => ({
  urn: "soundcloud:playlists:1",
  title: "Night Drive",
  description: "Late-night synths",
  sharing: "public",
  playlist_type: "playlist",
  track_count: 2,
  artwork_url: "https://img.test/playlist.jpg",
  permalink_url: "https://soundcloud.com/ada/sets/night-drive",
  ean: null,
  user: user(),
  ...overrides,
});

interface PageFixture<A> {
  collection: ReadonlyArray<A>;
  next_href?: string;
}

const page = <A>(
  collection: ReadonlyArray<A>,
  nextHref?: string,
): PageFixture<A> => {
  const fixture: PageFixture<A> = { collection };

  if (nextHref !== undefined) fixture.next_href = nextHref;

  return fixture;
};

interface RecordedCall {
  readonly url: URL;
  readonly method: string;
  readonly body: string | null;
  readonly request: Request;
}

type Responder = (request: Request) => Response | Promise<Response>;

const record = (handler: Responder) => {
  const calls: RecordedCall[] = [];
  const mock = vi.fn(async (request: Request) => {
    const body =
      request.method === "GET" ? null : await request.clone().text();

    calls.push({ url: new URL(request.url), method: request.method, body, request });

    return handler(request);
  });

  vi.stubGlobal("fetch", mock);

  return { mock, calls };
};

const responses = (
  bodies: ReadonlyArray<Response | ((request: Request) => Response)>,
) => {
  const queue = [...bodies];

  return record((request) => {
    const next = queue.shift();

    if (next === undefined) {
      throw new Error(`Unexpected request to ${request.url}`);
    }

    return typeof next === "function" ? next(request) : next;
  });
};

const collect = <A, E>(stream: Stream.Stream<A, E>): Promise<ReadonlyArray<A>> =>
  Effect.runPromise(Stream.runCollect(stream));

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);

/** The fields of a declared failure this suite inspects. */
interface Failure {
  readonly _tag?: string;
  readonly service?: string;
  readonly status?: number | null;
  readonly message?: string;
}

const failureOf = (promise: Promise<unknown>): Promise<Failure> =>
  promise.then(
    () => {
      throw new Error("Expected the call to fail");
    },
    // SAFETY: the suite controls the program under test, so a rejection is one
    // of the declared failures read through the fields above.
    (error: unknown) => error as Failure,
  );

const reader = (): LibraryReader => Option.getOrThrow(service().libraryRead);

const writer = (): LibraryWriter => Option.getOrThrow(service().libraryWrite);

const catalog = () => Option.getOrThrow(service().catalog);

const albumSearch = () =>
  Option.getOrThrow(Option.fromNullishOr(catalog().albumSearch));

const artistSearch = () =>
  Option.getOrThrow(Option.fromNullishOr(catalog().artistSearch));

const trackRef = (id: string): TrackRef => ({
  service: "soundcloud",
  id,
  title: id,
  artists: ["Ada"],
});

afterEach(() => vi.unstubAllGlobals());

describe("sign-in", () => {
  it("sends the browser to SoundCloud with PKCE and the state", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-123",
        redirectUri: "https://app.test/api/auth/soundcloud/callback",
        scopes: [],
        codeChallenge: "challenge-abc",
      }),
    );

    expect(url.origin).toBe("https://secure.soundcloud.com");
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.test/api/auth/soundcloud/callback",
    );
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-abc");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    // SoundCloud's documented default is a blank scope, so no empty
    // `scope=` is sent.
    expect(url.searchParams.has("scope")).toBe(false);
  });

  it("exchanges the code with the verifier and the client secret", async () => {
    const { calls } = responses([
      Response.json({
        access_token: "access-token",
        refresh_token: "refresh-token",
        expires_in: 3599,
        scope: "",
        token_type: "bearer",
      }),
    ]);

    const tokens = await Effect.runPromise(
      service().auth.exchangeCode({
        code: "the-code",
        redirectUri: "https://app.test/api/auth/soundcloud/callback",
        codeVerifier: "the-verifier",
      }),
    );

    const [call] = calls;
    const body = new URLSearchParams(call?.body ?? "");

    expect(call?.url.origin).toBe("https://secure.soundcloud.com");
    expect(call?.url.pathname).toBe("/oauth/token");
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("client_id")).toBe("client-id");
    expect(body.get("client_secret")).toBe("client-secret");
    expect(body.get("redirect_uri")).toBe(
      "https://app.test/api/auth/soundcloud/callback",
    );
    expect(body.get("code")).toBe("the-code");
    expect(body.get("code_verifier")).toBe("the-verifier");
    expect(tokens).toEqual({
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresInMs: 3_599_000,
      scopes: [],
    });
  });

  it("refreshes with the rotated refresh token", async () => {
    const { calls } = responses([
      Response.json({
        access_token: "new-access",
        refresh_token: "rotated-refresh",
        expires_in: 3599,
      }),
    ]);

    const tokens = await Effect.runPromise(
      service().auth.refresh({
        refreshToken: "old-refresh",
        externalUserId: "soundcloud:users:1",
      }),
    );

    const body = new URLSearchParams(calls[0]?.body ?? "");

    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("old-refresh");
    expect(body.get("client_secret")).toBe("client-secret");
    // The documented refresh call does not send a redirect URI.
    expect(body.has("redirect_uri")).toBe(false);
    expect(tokens.refreshToken).toBe("rotated-refresh");
    expect(tokens.expiresInMs).toBe(3_599_000);
  });

  it("turns an invalid grant into a sign-in failure", async () => {
    responses([
      new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    ]);

    const failure = await failureOf(
      Effect.runPromise(
        service().auth.exchangeCode({
          code: "stale",
          redirectUri: "https://app.test/callback",
          codeVerifier: "verifier",
        }),
      ),
    );

    expect(failure._tag).toBe("ServiceUnauthorized");
    expect(failure.service).toBe("soundcloud");
  });

  it("keeps a rejected application credential as a server failure", async () => {
    responses([
      new Response(JSON.stringify({ error: "invalid_client" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    ]);

    const failure = await failureOf(
      Effect.runPromise(
        service().auth.refresh({
          refreshToken: "refresh-token",
          externalUserId: "soundcloud:users:1",
        }),
      ),
    );

    // One bad secret must not mark every connected account for re-auth.
    expect(failure._tag).toBe("ServiceUpstreamError");
    expect(failure.status).toBe(401);
  });

  it("reads the identity from /me with SoundCloud's OAuth header", async () => {
    const { calls } = responses([
      Response.json({
        urn: "soundcloud:users:1",
        username: "ada",
        full_name: "Ada Lovelace",
        avatar_url: "https://img.test/ada.jpg",
        email: "ada@example.com",
      }),
    ]);

    const identity = await Effect.runPromise(
      service().auth.identity("access-token"),
    );

    expect(calls[0]?.url.toString()).toBe("https://api.soundcloud.com/me");
    expect(calls[0]?.request.headers.get("authorization")).toBe(
      "OAuth access-token",
    );
    expect(identity).toEqual({
      externalUserId: "soundcloud:users:1",
      displayName: "Ada Lovelace",
      email: "ada@example.com",
      emailVerified: false,
      avatarUrl: "https://img.test/ada.jpg",
    });
  });

  it("starts with an empty read and write scope set", () => {
    expect(service().auth.supportsPkce).toBe(true);
    expect(service().auth.scopes).toEqual({ read: [], write: [] });
  });
});

describe("library read", () => {
  it("pages playlists and maps the owner and visibility", async () => {
    const next =
      "https://api.soundcloud.com/me/playlists?cursor=2&linked_partitioning=true";
    const { calls } = responses([
      Response.json(
        page(
          [
            playlist(),
            playlist({
              urn: "soundcloud:playlists:2",
              sharing: "private",
              user: user({ urn: "soundcloud:users:other", username: "grace" }),
              artwork_url: null,
            }),
          ],
          next,
        ),
      ),
      Response.json(
        page([
          playlist({
            urn: "soundcloud:playlists:3",
            title: "Third",
            track_count: null,
          }),
        ]),
      ),
    ]);

    const pages = await collect(reader().playlists(connection));
    const [first, second] = calls;

    expect(pages).toHaveLength(2);
    expect(first?.url.pathname).toBe("/me/playlists");
    expect(first?.url.searchParams.get("linked_partitioning")).toBe("true");
    expect(first?.url.searchParams.get("limit")).toBe("200");
    expect(first?.url.searchParams.get("show_tracks")).toBe("false");
    expect(second?.url.toString()).toBe(next);
    expect(pages[0]?.[0]).toMatchObject({
      service: "soundcloud",
      id: "soundcloud:playlists:1",
      name: "Night Drive",
      description: "Late-night synths",
      public: true,
      collaborative: null,
      ownedByUser: true,
      trackCount: 2,
      imageUrl: "https://img.test/playlist.jpg",
      url: "https://soundcloud.com/ada/sets/night-drive",
    });
    // A private playlist owned by someone else is read-only for this account,
    // and its missing artwork falls back to the owner's avatar.
    expect(pages[0]?.[1]).toMatchObject({
      public: false,
      ownedByUser: false,
      imageUrl: "https://img.test/ada.jpg",
    });
    expect(pages[1]?.[0]?.trackCount).toBeNull();
  });

  it("does not follow a playlist page link to another host", async () => {
    const { calls } = responses([
      Response.json(
        page(
          [playlist()],
          "https://evil.test/me/playlists?cursor=2&linked_partitioning=true",
        ),
      ),
    ]);

    const pages = await collect(reader().playlists(connection));

    expect(pages.flat()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("reads playlist tracks in order without inventing an added date", async () => {
    const { calls } = responses([
      Response.json(
        page([
          track(),
          track({ urn: "soundcloud:tracks:2", title: "Outro" }),
          track({ urn: null }),
        ]),
      ),
    ]);

    const pages = await collect(
      reader().playlistItems(connection, "soundcloud:playlists:9"),
    );

    expect(calls[0]?.url.pathname).toBe(
      "/playlists/soundcloud:playlists:9/tracks",
    );
    expect(pages[0]?.map((item) => item.track.id)).toEqual([
      "soundcloud:tracks:1",
      "soundcloud:tracks:2",
    ]);
    expect(pages[0]?.[0]?.addedAt).toBeNull();
    expect(pages[0]?.[0]?.track).toMatchObject({
      service: "soundcloud",
      title: "Midnight City",
      artists: ["M83"],
      isrc: "USRC17607839",
      album: null,
      durationMs: 243000,
      imageUrl: "https://img.test/track.jpg",
    });
  });

  it("maps liked tracks, including their liked_at and older ISRC shape", async () => {
    const { calls } = responses([
      Response.json(
        page([
          track({ liked_at: "2024-01-02T03:04:05Z" }),
          track({
            urn: "soundcloud:tracks:2",
            title: "No Top-Level ISRC",
            isrc: null,
            publisher_metadata: { isrc: "OLD123" },
            metadata_artist: null,
            user: user({ username: "uploader" }),
            liked_at: null,
          }),
        ]),
      ),
    ]);

    const pages = await collect(reader().likedTracks(connection));

    expect(calls[0]?.url.pathname).toBe("/me/likes/tracks");
    expect(pages[0]?.[0]?.addedAt).toBe("2024-01-02T03:04:05Z");
    expect(pages[0]?.[0]?.track.isrc).toBe("USRC17607839");
    // The uploader is the artist when SoundCloud omits metadata_artist.
    expect(pages[0]?.[1]?.track.isrc).toBe("OLD123");
    expect(pages[0]?.[1]?.track.artists).toEqual(["uploader"]);
    // The uploader is also the artist ref, so a stats row can link to it.
    expect(pages[0]?.[0]?.track.artistRefs).toEqual([
      {
        service: "soundcloud",
        id: "soundcloud:users:1",
        name: "ada",
        imageUrl: "https://img.test/ada.jpg",
        url: "https://soundcloud.com/ada",
      },
    ]);
  });

  it("keeps only albums from liked playlists", async () => {
    const { calls } = responses([
      Response.json(
        page([
          playlist({
            urn: "soundcloud:playlists:album",
            title: "Hurry Up, We're Dreaming",
            playlist_type: "album",
            ean: "0886919898623",
            user: user({ username: "M83" }),
            artwork_url: null,
          }),
          playlist({
            urn: "soundcloud:playlists:mix",
            title: "A Mix",
            playlist_type: "playlist",
          }),
          playlist({ urn: null, playlist_type: "album" }),
        ]),
      ),
    ]);

    const pages = await collect(reader().savedAlbums(connection));

    expect(calls[0]?.url.pathname).toBe("/me/likes/playlists");
    expect(pages[0]).toEqual([
      {
        service: "soundcloud",
        id: "soundcloud:playlists:album",
        upc: "0886919898623",
        title: "Hurry Up, We're Dreaming",
        artists: ["M83"],
        imageUrl: "https://img.test/ada.jpg",
        url: "https://soundcloud.com/ada/sets/night-drive",
      },
    ]);
  });

  it("reads followed users as artists", async () => {
    const { calls } = responses([
      Response.json(
        page([
          user(),
          user({
            urn: "soundcloud:users:2",
            username: "grace",
            full_name: null,
            avatar_url: null,
            permalink_url: null,
          }),
          user({ urn: null }),
        ]),
      ),
    ]);

    const pages = await collect(reader().followedArtists(connection));

    expect(calls[0]?.url.pathname).toBe("/me/followings");
    expect(pages[0]).toEqual([
      {
        service: "soundcloud",
        id: "soundcloud:users:1",
        name: "ada",
        imageUrl: "https://img.test/ada.jpg",
        url: "https://soundcloud.com/ada",
      },
      {
        service: "soundcloud",
        id: "soundcloud:users:2",
        name: "grace",
        imageUrl: null,
        url: null,
      },
    ]);
  });

  it("turns a rejected token into a declared sign-in failure", async () => {
    responses([new Response(null, { status: 401 })]);

    const failure = await failureOf(
      collect(reader().playlists(connection)),
    );

    expect(failure._tag).toBe("ServiceUnauthorized");
  });
});

describe("library write", () => {
  it("creates a private playlist with the documented body", async () => {
    const { calls } = responses([
      Response.json(
        playlist({
          urn: "soundcloud:playlists:new",
          title: "Road Trip",
          description: "Songs for the car",
          sharing: "private",
          track_count: 0,
        }),
      ),
    ]);

    const created = await Effect.runPromise(
      writer().createPlaylist(connection, {
        name: "Road Trip",
        description: "Songs for the car",
        public: false,
      }),
    );

    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url.pathname).toBe("/playlists");
    expect(JSON.parse(calls[0]?.body ?? "null")).toEqual({
      playlist: {
        title: "Road Trip",
        description: "Songs for the car",
        sharing: "private",
        set_type: "playlist",
      },
    });
    expect(created).toMatchObject({
      service: "soundcloud",
      id: "soundcloud:playlists:new",
      name: "Road Trip",
      public: false,
      ownedByUser: true,
      trackCount: 0,
    });
  });

  it("appends to the existing ordered list rather than replacing it", async () => {
    const { calls } = responses([
      Response.json(
        page([
          track({ urn: "soundcloud:tracks:existing" }),
          track({ urn: "soundcloud:tracks:existing" }),
        ]),
      ),
      Response.json({}),
    ]);

    await Effect.runPromise(
      writer().addToPlaylist(connection, "soundcloud:playlists:1", [
        trackRef("soundcloud:tracks:existing"),
        trackRef("soundcloud:tracks:existing"),
        trackRef("soundcloud:tracks:existing"),
        trackRef("soundcloud:tracks:new"),
      ]),
    );

    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url.pathname).toBe(
      "/playlists/soundcloud:playlists:1/tracks",
    );
    expect(calls[1]?.method).toBe("PUT");
    expect(calls[1]?.url.pathname).toBe("/playlists/soundcloud:playlists:1");
    // The first two incoming copies match the two already there; the third is
    // an intentional repeat, and the new track follows in order.
    expect(JSON.parse(calls[1]?.body ?? "null")).toEqual({
      playlist: {
        tracks: [
          { urn: "soundcloud:tracks:existing" },
          { urn: "soundcloud:tracks:existing" },
          { urn: "soundcloud:tracks:existing" },
          { urn: "soundcloud:tracks:new" },
        ],
      },
    });
  });

  it("sends a large playlist in progressive chunks", async () => {
    const incoming = Array.from({ length: 205 }, (_, index) =>
      trackRef(`soundcloud:tracks:${index}`),
    );
    const { calls } = record((request) =>
      request.method === "GET" ? Response.json(page([])) : Response.json({}),
    );

    await Effect.runPromise(
      writer().addToPlaylist(connection, "soundcloud:playlists:1", incoming),
    );

    const puts = calls.filter((call) => call.method === "PUT");
    const bodies = puts.map(
      (call) =>
        JSON.parse(call.body ?? "null") as {
          playlist: { tracks: ReadonlyArray<{ urn: string }> };
        },
    );

    expect(puts).toHaveLength(3);
    expect(bodies.map((body) => body.playlist.tracks.length)).toEqual([
      100, 200, 205,
    ]);
    expect(bodies[2]?.playlist.tracks.map((item) => item.urn)).toEqual(
      incoming.map((track) => track.id),
    );
  });

  it("likes tracks one request at a time and skips other services", async () => {
    const { calls } = record(() => Response.json({}));

    await Effect.runPromise(
      writer().likeTracks(connection, [
        trackRef("soundcloud:tracks:1"),
        { service: "spotify", id: "spotify-id", title: "Elsewhere", artists: [] },
        trackRef("soundcloud:tracks:2"),
      ]),
    );

    expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
      ["POST", "/likes/tracks/soundcloud:tracks:1"],
      ["POST", "/likes/tracks/soundcloud:tracks:2"],
    ]);
  });

  it("likes albums as playlists and follows users", async () => {
    const { calls } = record(() => Response.json({}));

    await Effect.runPromise(
      writer().saveAlbums(connection, [
        {
          service: "soundcloud",
          id: "soundcloud:playlists:album",
          title: "An album",
          artists: ["M83"],
        },
      ]),
    );
    await Effect.runPromise(
      writer().followArtists(connection, [
        {
          service: "soundcloud",
          id: "soundcloud:users:2",
          name: "grace",
        },
      ]),
    );

    expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
      ["POST", "/likes/playlists/soundcloud:playlists:album"],
      ["PUT", "/me/followings/soundcloud:users:2"],
    ]);
  });
});

describe("catalog", () => {
  it("searches playable tracks and keeps the ISRC when there is one", async () => {
    const { calls } = responses([
      Response.json(
        page(
          [
            track(),
            track({ urn: "soundcloud:tracks:blocked", access: "blocked" }),
          ],
          "https://api.soundcloud.com/tracks?cursor=2&linked_partitioning=true",
        ),
      ),
    ]);

    const pages = await collect(
      catalog().search(connection, { text: "midnight city", limit: 25 }),
    );
    const url = calls[0]?.url;

    // One page only: the matcher's Stream.take counts pages, so following
    // next_href would spend the whole search budget on candidates it drops.
    expect(calls).toHaveLength(1);
    expect(pages).toHaveLength(1);

    expect(url?.pathname).toBe("/tracks");
    expect(url?.searchParams.get("q")).toBe("midnight city");
    expect(url?.searchParams.get("access")).toBe("playable");
    expect(url?.searchParams.get("linked_partitioning")).toBe("true");
    expect(url?.searchParams.get("limit")).toBe("25");
    expect(pages[0]).toHaveLength(1);
    expect(pages[0]?.[0]).toMatchObject({
      service: "soundcloud",
      id: "soundcloud:tracks:1",
      isrc: "USRC17607839",
    });
  });

  it("does not search for a blank query", async () => {
    const pages = await collect(catalog().search(connection, { text: "  " }));

    expect(pages).toEqual([]);
  });

  it("finds a followed artist by username", async () => {
    const { calls } = responses([
      Response.json(
        page([
          {
            urn: "soundcloud:users:1",
            username: "M83",
            full_name: "M83",
            avatar_url: null,
            permalink_url: "https://soundcloud.com/m83",
          },
        ]),
      ),
    ]);

    const found = await run(artistSearch()(connection, "M83"));

    expect(calls[0]?.url.pathname).toBe("/users");
    expect(calls[0]?.url.searchParams.get("q")).toBe("M83");
    expect(Option.getOrThrow(found)).toMatchObject({
      service: "soundcloud",
      id: "soundcloud:users:1",
      name: "M83",
    });
  });

  it("finds a saved album by its exact title", async () => {
    const { calls } = responses([
      Response.json(
        page([
          playlist({
            urn: "soundcloud:playlists:album",
            title: "Hurry Up, We're Dreaming",
            playlist_type: "album",
            ean: "00602527876482",
          }),
        ]),
      ),
    ]);

    const found = await run(
      albumSearch()(connection, {
        title: "Hurry Up, We're Dreaming",
        artist: "M83",
      }),
    );

    expect(calls[0]?.url.pathname).toBe("/playlists");
    expect(Option.getOrThrow(found)).toMatchObject({
      id: "soundcloud:playlists:album",
      upc: "00602527876482",
    });
  });

  it("does not treat a playlist as an album", async () => {
    responses([
      Response.json(
        page([playlist({ title: "Night Drive", playlist_type: "playlist" })]),
      ),
    ]);

    const found = await run(
      albumSearch()(connection, { title: "Night Drive", artist: "Ada" }),
    );

    expect(Option.isNone(found)).toBe(true);
  });

  it("declares that ISRC lookup is not meaningful", async () => {
    const result = await Effect.runPromise(
      catalog().byIsrc(connection, "USRC17607839"),
    );

    expect(catalog().supportsIsrc).toBe(false);
    expect(Option.isNone(result)).toBe(true);
  });
});

describe("service shape", () => {
  it("has no history, now playing or native rankings", () => {
    const soundcloud = service();

    expect(Option.isNone(soundcloud.history)).toBe(true);
    expect(Option.isNone(soundcloud.backfill)).toBe(true);
    expect(Option.isNone(soundcloud.nowPlaying)).toBe(true);
    expect(Option.isNone(soundcloud.top)).toBe(true);
    expect(Option.isSome(soundcloud.libraryRead)).toBe(true);
    expect(Option.isSome(soundcloud.libraryWrite)).toBe(true);
    expect(soundcloud.capabilities).toMatchObject({
      history: { api: "none", backfill: false, fileImport: false },
      nowPlaying: false,
      topLists: "none",
      library: {
        playlists: "readwrite",
        likedTracks: "readwrite",
        savedAlbums: "readwrite",
        followedArtists: "readwrite",
      },
      catalog: { isrc: false, search: true },
      writeBatch: "whole-list",
    });
  });
});
