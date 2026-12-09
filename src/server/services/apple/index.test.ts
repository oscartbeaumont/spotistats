import { Effect, Layer, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Flags } from "../../flags";
import { MusicServices } from "../registry";
import { ServiceNotSupported, ServiceUnauthorized } from "../errors";
import type { ServiceConnection } from "../MusicService";
import {
  clearAppleCaches,
  createAppleMusicService,
  diffRecent,
  verifyMusicUserToken,
  type AppleBindings,
} from ".";
import { musicServices } from "..";
import { encodeBase64Url } from "../../crypto";
import type { AppleJwk } from "./schemas";
import {
  generateAppleKeyPair,
  limiterNamespace,
  limiterStub,
  noWaiting,
} from "./testSupport";

const key = await generateAppleKeyPair();

const bindings = (privateKeyPem = key.privateKeyPem): AppleBindings => ({
  UPSTREAM_LIMITER: limiterNamespace(limiterStub()),
  APPLE_TEAM_ID: "TEAM123456",
  APPLE_KEY_ID: "KEY7890123",
  APPLE_PRIVATE_KEY: privateKeyPem,
  APPLE_CLIENT_ID: "com.spotistats.web",
  APPLE_CLIENT_SECRET: "client-secret.jwt",
});

const connection: ServiceConnection = {
  identityId: "identity-1",
  externalUserId: "apple-user-1",
  accessToken: "music-user-token",
  scopes: [],
};

const at = 1_800_000_000_000;

const service = (options: { privateKeyPem?: string; now?: () => number } = {}) =>
  createAppleMusicService(bindings(options.privateKeyPem), {
    now: options.now ?? (() => at),
    upstream: noWaiting,
  });

const required = <A>(value: Option.Option<A>): A => Option.getOrThrow(value);

const song = (
  id: string,
  overrides: {
    name?: string;
    artistName?: string;
    albumName?: string;
    durationInMillis?: number;
    isrc?: string;
    library?: boolean;
    catalogId?: string;
    artwork?: boolean;
  } = {},
) => ({
  id,
  type: overrides.library === true ? "library-songs" : "songs",
  attributes: {
    name: overrides.name ?? `Song ${id}`,
    artistName: overrides.artistName ?? "Ada",
    albumName: overrides.albumName ?? "Album",
    durationInMillis: overrides.durationInMillis ?? 180_000,
    isrc: overrides.isrc ?? null,
    playParams:
      overrides.catalogId === undefined
        ? null
        : { id: overrides.catalogId, catalogId: overrides.catalogId },
    artwork:
      overrides.artwork === false
        ? null
        : { url: "https://is1.example.test/{w}x{h}bb.jpg" },
  },
});

const album = (
  id: string,
  overrides: { name?: string; artistName?: string; upc?: string } = {},
) => ({
  id,
  type: "albums",
  attributes: {
    name: overrides.name ?? `Album ${id}`,
    artistName: overrides.artistName ?? "Ada",
    upc: overrides.upc ?? null,
    artwork: { url: "https://is1.example.test/{w}x{h}bb.jpg" },
  },
});

const playlist = (
  id: string,
  overrides: {
    name?: string;
    canEdit?: boolean;
    trackTotal?: number;
  } = {},
) => ({
  id,
  type: "library-playlists",
  attributes: {
    name: overrides.name ?? `Playlist ${id}`,
    canEdit: overrides.canEdit ?? true,
    isPublic: false,
    description: { standard: "A list" },
  },
  relationships: {
    tracks: { data: [], meta: { total: overrides.trackTotal ?? 0 } },
  },
});

interface Call {
  readonly method: string;
  readonly url: URL;
  readonly body: string | null;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

interface ParsedBody {
  readonly data: ReadonlyArray<unknown>;
}

const parsedBody = (body: string | null): ParsedBody =>
  JSON.parse(body ?? "{}") as ParsedBody;

const stubFetch = (
  handler: (call: Call) => Response | undefined,
): Call[] => {
  const calls: Call[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const body = request.method === "GET" ? null : await request.text();
      const call = { method: request.method, url: new URL(request.url), body };

      calls.push(call);

      const response = handler(call);

      if (response === undefined) {
        throw new Error(`Unexpected ${request.method} ${request.url}`);
      }

      return response;
    }),
  );

  return calls;
};

const storefront = (call: Call): Response | undefined =>
  call.url.pathname === "/v1/me/storefront"
    ? json({ data: [{ id: "us", type: "storefronts" }] })
    : undefined;

const pages = <A>(
  stream: Stream.Stream<ReadonlyArray<A>, unknown>,
): Promise<ReadonlyArray<ReadonlyArray<A>>> =>
  Effect.runPromise(Stream.runCollect(stream));

const collect = <A, E>(
  stream: Stream.Stream<A, E>,
): Promise<ReadonlyArray<A>> => Effect.runPromise(Stream.runCollect(stream));

afterEach(() => {
  vi.unstubAllGlobals();
  clearAppleCaches();
});

describe("diffRecent", () => {
  it("treats every item as new on the first poll and walks back by duration", () => {
    const diff = diffRecent(
      [],
      [
        { id: "a", durationMs: 1_000 },
        { id: "b", durationMs: 2_000 },
      ],
      10_000,
    );

    expect(diff.items).toEqual([
      { id: "a", position: 0, playedAtMs: 9_000 },
      { id: "b", position: 1, playedAtMs: 7_000 },
    ]);
    expect(diff.cursor).toBe(JSON.stringify(["a", "b"]));
  });

  it("does not report anything when the list has not moved", () => {
    const diff = diffRecent(
      ["a", "b"],
      [
        { id: "a", durationMs: 1_000 },
        { id: "b", durationMs: 1_000 },
      ],
      10_000,
    );

    expect(diff.items).toEqual([]);
  });

  it("reports only the leading items before the first known one", () => {
    const diff = diffRecent(
      ["c"],
      [
        { id: "a", durationMs: 1_000 },
        { id: "b", durationMs: 1_000 },
        { id: "c", durationMs: 1_000 },
        { id: "d", durationMs: 1_000 },
      ],
      10_000,
    );

    expect(diff.items.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("counts a replayed known song at the head as new", () => {
    // A replay that was already in the window lands at the top of Apple's
    // list; matching the whole shifted suffix must keep it as a new play.
    const diff = diffRecent(
      ["a", "b", "c"],
      [
        { id: "a", durationMs: 1_000 },
        { id: "d", durationMs: 2_000 },
        { id: "b", durationMs: 3_000 },
        { id: "c", durationMs: 4_000 },
      ],
      10_000,
    );

    expect(diff.items.map((item) => item.id)).toEqual(["a", "d"]);
  });

  it("counts the previous head replayed alone as new", () => {
    const diff = diffRecent(
      ["a", "b", "c"],
      [
        { id: "b", durationMs: 1_000 },
        { id: "a", durationMs: 1_000 },
        { id: "c", durationMs: 1_000 },
      ],
      10_000,
    );

    expect(diff.items.map((item) => item.id)).toEqual(["b"]);
  });

  it("treats a completely new list as all new", () => {
    const diff = diffRecent(
      ["old"],
      [
        { id: "a", durationMs: 1_000 },
        { id: "b", durationMs: 1_000 },
      ],
      10_000,
    );

    expect(diff.items.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("stores an empty cursor for an empty list", () => {
    expect(diffRecent(["a"], [], 10_000)).toEqual({
      items: [],
      cursor: "[]",
      polledAtMs: 10_000,
    });
  });
});

describe("history.fetchSince", () => {
  it("writes approximate plays with a cursor", async () => {
    stubFetch((call) =>
      call.url.pathname === "/v1/me/recent/played/tracks"
        ? json({
            data: [
              song("a", { durationInMillis: 1_000 }),
              song("b", { durationInMillis: 2_000 }),
            ],
          })
        : undefined,
    );

    const result = await collect(
      required(service().history).fetchSince(connection, null),
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.plays).toHaveLength(2);
    expect(result[0]?.plays[0]).toMatchObject({
      playedAtMs: at - 1_000,
      precision: "approx",
      sourcePlayId: `apple:a:${at}:0`,
      track: { service: "apple-music", id: "a", title: "Song a" },
    });
    expect(result[0]?.plays[1]).toMatchObject({
      playedAtMs: at - 3_000,
      sourcePlayId: `apple:b:${at}:1`,
    });
  });

  it("reports nothing when the poll is unchanged", async () => {
    const cursor = JSON.stringify(["a", "b"]);

    stubFetch(() =>
      json({
        data: [song("a"), song("b")],
      }),
    );

    const result = await collect(
      required(service().history).fetchSince(connection, cursor),
    );

    expect(result[0]?.plays).toEqual([]);
  });

  it("maps a rejected user token to ServiceUnauthorized", async () => {
    stubFetch(() => new Response("denied", { status: 401 }));

    await expect(
      collect(required(service().history).fetchSince(connection, null)),
    ).rejects.toMatchObject({ _tag: "ServiceUnauthorized" });
  });

  it("maps a 403 to ServiceUnauthorized as well", async () => {
    stubFetch(() => new Response("forbidden", { status: 403 }));

    await expect(
      collect(required(service().history).fetchSince(connection, null)),
    ).rejects.toMatchObject({ _tag: "ServiceUnauthorized" });
  });
});

describe("catalog", () => {
  it("looks a track up by ISRC in the account's storefront", async () => {
    stubFetch(
      (call) =>
        storefront(call) ??
        (call.url.pathname === "/v1/catalog/us/songs"
          ? json({
              data: [
                song("catalog-1", {
                  name: "One More Time",
                  artistName: "Daft Punk",
                  isrc: "GBAYE0000001",
                }),
              ],
            })
          : undefined),
    );

    const result = await Effect.runPromise(
      required(service().catalog).byIsrc(connection, "GBAYE0000001"),
    );

    expect(Option.getOrNull(result)).toEqual({
      service: "apple-music",
      id: "catalog-1",
      isrc: "GBAYE0000001",
      title: "One More Time",
      artists: ["Daft Punk"],
      album: "Album",
      durationMs: 180_000,
      imageUrl: "https://is1.example.test/300x300bb.jpg",
      url: null,
    });
  });

  it("searches the catalog and streams the tracks", async () => {
    const calls = stubFetch(
      (call) =>
        storefront(call) ??
        (call.url.pathname === "/v1/catalog/us/search"
          ? json({
              data: [
                song("catalog-1", { name: "One More Time" }),
                song("catalog-2", { name: "Digital Love" }),
              ],
            })
          : undefined),
    );

    const result = await pages(
      required(service().catalog).search(connection, {
        text: "daft punk",
        limit: 5,
      }),
    );

    expect(result[0]?.map((track) => track.title)).toEqual([
      "One More Time",
      "Digital Love",
    ]);
    expect(calls[1]?.url.searchParams.get("types")).toBe("songs");
    expect(calls[1]?.url.searchParams.get("term")).toBe("daft punk");
    expect(calls[1]?.url.searchParams.get("limit")).toBe("5");
  });

  it("reuses the storefront for the same user token", async () => {
    const calls = stubFetch(
      (call) =>
        storefront(call) ??
        (call.url.pathname === "/v1/catalog/us/search"
          ? json({ data: [] })
          : undefined),
    );
    const catalog = required(service().catalog);

    await pages(catalog.search(connection, { text: "a" }));
    await pages(catalog.search(connection, { text: "b" }));

    expect(
      calls.filter((call) => call.url.pathname === "/v1/me/storefront"),
    ).toHaveLength(1);
  });
});

describe("libraryRead", () => {
  it("follows playlist pagination and maps ownership", async () => {
    stubFetch((call) =>
      call.url.pathname === "/v1/me/library/playlists"
        ? call.url.searchParams.get("offset") === "1"
          ? json({ data: [playlist("p2", { name: "Second", canEdit: false })] })
          : json({
              data: [playlist("p1", { name: "First", trackTotal: 12 })],
              next: "/v1/me/library/playlists?offset=1",
            })
        : undefined,
    );

    const result = await pages(
      required(service().libraryRead).playlists(connection),
    );

    expect(result.flat().map((item) => item.name)).toEqual(["First", "Second"]);
    expect(result[0]?.[0]).toMatchObject({
      id: "p1",
      ownedByUser: true,
      trackCount: 12,
      description: "A list",
    });
    expect(result[1]?.[0]?.ownedByUser).toBe(false);
  });

  it("does not follow a next link to another host", async () => {
    const calls = stubFetch(() =>
      json({
        data: [playlist("p1")],
        next: "https://evil.example/v1/me/library/playlists?offset=1",
      }),
    );

    const result = await pages(
      required(service().libraryRead).playlists(connection),
    );

    // The next link would carry the developer and Music User Tokens with it,
    // so the page ends rather than sending them to another origin.
    expect(result.flat().map((item) => item.id)).toEqual(["p1"]);
    expect(calls).toHaveLength(1);
  });

  it("maps playlist items as library tracks", async () => {
    stubFetch(() =>
      json({
        data: [song("i.1", { library: true, catalogId: "catalog-1" })],
      }),
    );

    const result = await pages(
      required(service().libraryRead).playlistItems(connection, "p1"),
    );

    expect(result[0]?.[0]).toEqual({
      track: expect.objectContaining({
        service: "apple-music",
        id: "catalog-1",
        title: "Song i.1",
      }),
      addedAt: null,
    });
  });

  it("keeps only loved library songs", async () => {
    stubFetch((call) => {
      if (call.url.pathname === "/v1/me/library/songs") {
        return json({
          data: [
            song("i.1", { library: true }),
            song("i.2", { library: true }),
            song("i.3", { library: true }),
          ],
        });
      }

      if (call.url.pathname === "/v1/me/ratings/library-songs") {
        return json({
          data: [
            { id: "i.1", type: "ratings", attributes: { value: 1 } },
            { id: "i.2", type: "ratings", attributes: { value: -1 } },
            { id: "i.3", type: "ratings", attributes: { value: 1 } },
          ],
        });
      }

      return undefined;
    });

    const result = await pages(
      required(service().libraryRead).likedTracks(connection),
    );

    expect(result[0]?.map((entry) => entry.track.id)).toEqual(["i.1", "i.3"]);
  });

  it("maps saved albums with their UPC", async () => {
    stubFetch(() =>
      json({ data: [album("album-1", { name: "Discovery", upc: "123" })] }),
    );

    const result = await pages(
      required(service().libraryRead).savedAlbums(connection),
    );

    expect(result[0]?.[0]).toMatchObject({
      service: "apple-music",
      id: "album-1",
      title: "Discovery",
      upc: "123",
    });
  });

  it("reports followed artists as unsupported", async () => {
    await expect(
      pages(required(service().libraryRead).followedArtists(connection)),
    ).rejects.toBeInstanceOf(ServiceNotSupported);
  });
});

describe("libraryWrite", () => {
  it("creates a playlist and returns its ref", async () => {
    const calls = stubFetch(() =>
      json({ data: [playlist("new-playlist", { name: "Road Trip" })] }),
    );

    const created = await Effect.runPromise(
      required(service().libraryWrite).createPlaylist(connection, {
        name: "Road Trip",
        description: "Summer",
      }),
    );

    expect(created).toMatchObject({
      id: "new-playlist",
      name: "Road Trip",
      service: "apple-music",
    });
    expect(calls[0]?.method).toBe("POST");
    expect(parsedBody(calls[0]?.body ?? null)).toMatchObject({
      attributes: { name: "Road Trip", description: "Summer" },
      relationships: { tracks: { data: [] } },
    });
  });

  it("adds tracks in batches of 100 with the songs type", async () => {
    const calls = stubFetch(() => new Response(null, { status: 204 }));
    const tracks = Array.from({ length: 250 }, (_, index) => ({
      service: "apple-music" as const,
      id: String(index + 1),
      title: `Song ${index + 1}`,
      artists: ["Ada"],
    }));

    await Effect.runPromise(
      required(service().libraryWrite).addToPlaylist(connection, "p1", tracks),
    );

    expect(calls).toHaveLength(3);
    expect(
      calls.map((call) => parsedBody(call.body).data.length),
    ).toEqual([100, 100, 50]);
    expect(parsedBody(calls[0]?.body ?? null).data[0]).toEqual({
      id: "1",
      type: "songs",
    });
  });

  it("sets a love rating on catalog and library songs", async () => {
    const calls = stubFetch(() => new Response(null, { status: 204 }));

    await Effect.runPromise(
      required(service().libraryWrite).likeTracks(connection, [
        {
          service: "apple-music",
          id: "123",
          title: "Song",
          artists: ["Ada"],
        },
        {
          service: "apple-music",
          id: "i.abc",
          title: "Library song",
          artists: ["Ada"],
        },
      ]),
    );

    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
      "PUT /v1/me/ratings/songs/123",
      "PUT /v1/me/ratings/library-songs/i.abc",
    ]);
    expect(parsedBody(calls[0]?.body ?? null)).toEqual({
      type: "rating",
      attributes: { value: 1 },
    });
  });

  it("saves albums through the ids[albums] query", async () => {
    const calls = stubFetch(() => new Response(null, { status: 204 }));

    await Effect.runPromise(
      required(service().libraryWrite).saveAlbums(connection, [
        { service: "apple-music", id: "1", title: "A", artists: ["Ada"] },
        { service: "apple-music", id: "2", title: "B", artists: ["Ada"] },
      ]),
    );

    expect(calls[0]?.url.pathname).toBe("/v1/me/library");
    expect(calls[0]?.url.searchParams.get("ids[albums]")).toBe("1,2");
  });

  it("reports followed artists as unsupported", async () => {
    await expect(
      Effect.runPromise(
        required(service().libraryWrite).followArtists(connection, []),
      ),
    ).rejects.toBeInstanceOf(ServiceNotSupported);
  });
});

describe("top", () => {
  it("reports heavy rotation as albums", async () => {
    stubFetch(() =>
      json({ data: [album("album-1", { name: "Discovery" })] }),
    );

    const result = await collect(
      required(service().top).top(connection, {
        kind: "albums",
        range: "alltime",
        limit: 10,
      }),
    );

    expect(result[0]?.items).toEqual([
      {
        kind: "album",
        album: expect.objectContaining({ id: "album-1", title: "Discovery" }),
      },
    ]);
    expect(result[0]?.nextOffset).toBeNull();
  });

  it("keeps albums when heavy rotation mixes in playlists and stations", async () => {
    stubFetch(() =>
      json({
        data: [
          album("album-1", { name: "Discovery" }),
          {
            id: "pl.1",
            type: "library-playlists",
            // Playlists have no artistName; decoding the page as albums used
            // to fail the whole ranking here.
            attributes: { name: "Chill" },
          },
          {
            id: "ra.1",
            type: "stations",
            attributes: { name: "Beats 1", isLive: true },
          },
        ],
      }),
    );

    const result = await collect(
      required(service().top).top(connection, {
        kind: "albums",
        range: "alltime",
        limit: 10,
      }),
    );

    expect(result[0]?.items).toEqual([
      {
        kind: "album",
        album: expect.objectContaining({ id: "album-1", title: "Discovery" }),
      },
    ]);
  });

  it("has nothing for a track or artist ranking", async () => {
    stubFetch(() => json({ data: [] }));

    const result = await collect(
      required(service().top).top(connection, {
        kind: "tracks",
        range: "4weeks",
        limit: 10,
      }),
    );

    expect(result).toEqual([]);
  });
});

describe("auth", () => {
  it("uses Apple's authorize URL", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-1",
        redirectUri: "https://spotistats.test/api/auth/apple-music/callback",
        scopes: ["name", "email"],
      }),
    );

    expect(url.pathname).toBe("/auth/authorize");
    expect(url.searchParams.get("response_mode")).toBe("form_post");
  });

  it("exchanges a code for the identity token", async () => {
    const calls = stubFetch(() =>
      json({
        access_token: "apple-access",
        refresh_token: "apple-refresh",
        id_token: "header.payload.signature",
        expires_in: 3_600,
      }),
    );

    const tokens = await Effect.runPromise(
      service().auth.exchangeCode({
        code: "code-1",
        redirectUri: "https://spotistats.test/callback",
      }),
    );

    expect(tokens).toEqual({
      accessToken: "header.payload.signature",
      refreshToken: "apple-refresh",
      expiresInMs: null,
      scopes: [],
    });
    expect(calls[0]?.url.pathname).toBe("/auth/token");
    expect(calls[0]?.body).toContain("grant_type=authorization_code");
  });

  it("keeps a rejected client as a server failure", async () => {
    // The client secret is a JWT this server signs; Apple rejecting it is our
    // key or client id, not the person's authorization, so it must not mark
    // every Apple connection for re-auth.
    stubFetch(() => json({ error: "invalid_client" }, 400));

    await expect(
      Effect.runPromise(
        service().auth.exchangeCode({
          code: "code-1",
          redirectUri: "https://spotistats.test/callback",
        }),
      ),
    ).rejects.toMatchObject({ _tag: "ServiceUpstreamError" });
  });

  it("verifies an id_token against Apple's published keys", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const kid = "apple-key-1";
    const header = { alg: "RS256", kid, typ: "JWT" };
    const payload = {
      iss: "https://appleid.apple.com",
      aud: "com.spotistats.web",
      sub: "apple-user-1",
      exp: Math.floor(at / 1000) + 300,
      email: "ada@example.test",
      email_verified: "true",
    };
    const signingInput = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(payload))}`;
    const signature = await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      pair.privateKey,
      new TextEncoder().encode(signingInput),
    );
    const binary = Array.from(new Uint8Array(signature), (byte) =>
      String.fromCharCode(byte),
    ).join("");
    const token = `${signingInput}.${btoa(binary)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "")}`;

    stubFetch((call) =>
      call.url.hostname === "appleid.apple.com" &&
      call.url.pathname === "/auth/keys"
        ? json({
            keys: [
              {
                kty: "RSA",
                kid,
                n: jwk.n ?? "",
                e: jwk.e ?? "",
                alg: "RS256",
                use: "sig",
              } satisfies AppleJwk,
            ],
          })
        : undefined,
    );

    const identity = await Effect.runPromise(service().auth.identity(token));

    expect(identity).toEqual({
      externalUserId: "apple-user-1",
      displayName: null,
      email: "ada@example.test",
      emailVerified: true,
      avatarUrl: null,
    });
  });
});

describe("verifyMusicUserToken", () => {
  it("returns the storefront for a working token", async () => {
    stubFetch(() => json({ data: [{ id: "gb", type: "storefronts" }] }));

    await expect(
      Effect.runPromise(verifyMusicUserToken(bindings(), "user-token", {
        now: () => at,
        upstream: noWaiting,
      })),
    ).resolves.toEqual({ storefront: "gb" });
  });

  it("fails as ServiceUnauthorized when Apple refuses the token", async () => {
    stubFetch(() => new Response("invalid", { status: 401 }));

    await expect(
      Effect.runPromise(
        verifyMusicUserToken(bindings(), "user-token", {
          now: () => at,
          upstream: noWaiting,
        }),
      ),
    ).rejects.toBeInstanceOf(ServiceUnauthorized);
  });
});

/**
 * The registry constructs every service, so its bindings need the other
 * services' placeholder credentials as well as Apple's.
 */
const registryBindings = {
  ...bindings(),
  SPOTIFY_CLIENT_ID: "spotify-client-id",
  SPOTIFY_CLIENT_SECRET: "spotify-client-secret",
  LASTFM_API_KEY: "lastfm-key",
  LASTFM_SHARED_SECRET: "lastfm-secret",
  GOOGLE_CLIENT_ID: "google-client-id",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
  SOUNDCLOUD_CLIENT_ID: "soundcloud-client-id",
  SOUNDCLOUD_CLIENT_SECRET: "soundcloud-client-secret",
};

const registry = (enabled: boolean) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const music = yield* MusicServices;

      return yield* music.get("apple-music");
    }).pipe(
      Effect.provide(
        MusicServices.layer(musicServices(registryBindings)).pipe(
          Layer.provide(
            Flags.layer({
              FLAGS_OVERRIDE: JSON.stringify({
                "service-apple-music": enabled,
              }),
            }),
          ),
        ),
      ),
    ),
  );

describe("registry", () => {
  it("serves the Apple service when its flag is on", async () => {
    const apple = await registry(true);

    expect(apple.capabilities).toMatchObject({
      signIn: true,
      history: { api: "approx", backfill: false },
      topLists: "partial",
      library: { followedArtists: "none" },
      catalog: { isrc: true, search: true },
    });
  });

  it("refuses it when its flag is off", async () => {
    await expect(registry(false)).rejects.toMatchObject({
      _tag: "ServiceDisabled",
      service: "apple-music",
    });
  });
});
