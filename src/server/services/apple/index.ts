import { Effect, Option, Schema, Stream } from "effect";

import {
  Upstream,
  type LimiterSource,
  type UpstreamOptions,
} from "../../limiter/client";
import { defineMusicService } from "../capabilities";
import {
  ServiceNotSupported,
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "../errors";
import {
  isAuthorizationRejection,
  isClientCredentialFailure,
} from "~/lib/authorization";

import { nextPathFor, serviceFetch, serviceRequest } from "../http";
import type {
  Catalog,
  CatalogQuery,
  HistoryPage,
  HistorySource,
  LibraryReader,
  LibraryWriter,
  MusicService,
  NewPlaylist,
  OAuthProvider,
  OAuthTokens,
  ServiceConnection,
  ServiceIdentity,
  TopItem,
  TopSource,
} from "../MusicService";
import type {
  AlbumRef,
  HistoryPlay,
  LibraryTrack,
  PlaylistRef,
  TrackRef,
} from "../model";
import {
  appleDeveloperToken,
  clearDeveloperTokenCache,
  type AppleDeveloperTokenConfig,
} from "./developerToken";
import {
  Album,
  AlbumPage,
  type AppleJwk,
  AppleJwks,
  AppleTokenResponse,
  HeavyRotationPage,
  PlaylistPage,
  RatingPage,
  SongPage,
  StorefrontPage,
} from "./schemas";
import type { HeavyRotationItem, Playlist, Song } from "./schemas";
import {
  appleAuthorizeUrl,
  appleIdentity,
  appleJwksUrl,
  appleRefreshRequestBody,
  appleTokenEndpoint,
  appleTokenRequestBody,
  clearAppleJwksKeyCache,
  verifyAppleIdToken,
  type AppleSignInConfig,
} from "./signInWithApple";

/**
 * The Apple Music service (T15, ARCHITECTURE §6).
 *
 * Apple's API needs a developer token (the application) and a Music User Token
 * (the person). The developer token is signed here; the Music User Token is
 * minted by MusicKit JS in the browser and posted to
 * `POST /api/connections/apple-music/music-token`. Only the user token is
 * per-account, so it travels as the connection's access token.
 *
 * History is approximate: `/v1/me/recent/played/tracks` has no timestamps, so
 * a poll compares its ordered ids with the previous poll's and walks back from
 * the poll time by each track's duration. Every play is marked `approx`; the
 * exact Apple privacy export replaces these through dedupe (ARCHITECTURE §4).
 */

const apiBase = "https://api.music.apple.com";

/** Apple's library pages accept 100 items; a smaller default would triple the calls. */
const libraryPageSize = 100;

/** One recent-tracks page; Apple caps this endpoint at 30. */
const recentPageSize = 30;

/**
 * The recent list is short and unordered in time, so 50 items (two pages) is
 * enough to cover a long listening session without reading the whole library.
 */
const recentMax = 50;

/** Apple accepts 100 ids in a library or playlist write. */
const writeBatch = 100;

/** Apple's search endpoint caps `limit` for songs. */
const searchLimitMax = 25;

/** Apple's keys rotate rarely; the documented advice is a day's cache. */
const jwksTtlMs = 24 * 60 * 60 * 1000;

export interface AppleBindings extends LimiterSource {
  readonly APPLE_TEAM_ID: string;
  readonly APPLE_KEY_ID: string;
  readonly APPLE_PRIVATE_KEY: string;
  readonly APPLE_CLIENT_ID: string;
  readonly APPLE_CLIENT_SECRET: string;
}

export interface AppleOptions {
  /** Injected in tests so history timestamps and caches are deterministic. */
  readonly now?: () => number;
  /** Injected in tests so a 429 retry does not spend wall time. */
  readonly upstream?: UpstreamOptions;
}

interface ApplePage<A> {
  readonly data: ReadonlyArray<A>;
  readonly next?: string | null;
}

const artworkUrl = (
  artwork: { readonly url: string } | null | undefined,
): string | null =>
  artwork === undefined || artwork === null
    ? null
    : artwork.url.replaceAll("{w}", "300").replaceAll("{h}", "300");

/** The catalog id when Apple supplies one, else the resource's own id. */
const catalogId = (
  resource: { readonly id: string; readonly attributes: { readonly playParams?: Readonly<{ readonly id?: string | null; readonly catalogId?: string | null }> | null } },
): string => {
  const params = resource.attributes.playParams;

  return params?.catalogId ?? params?.id ?? resource.id;
};

const songRef = (song: Song): TrackRef | null => {
  const attributes = song.attributes;
  const title = attributes.name.trim();
  const artist = attributes.artistName.trim();

  if (title === "" || artist === "") return null;

  return {
    service: "apple-music",
    id: catalogId(song),
    isrc: attributes.isrc ?? null,
    title,
    artists: [artist],
    album: attributes.albumName ?? null,
    durationMs: attributes.durationInMillis ?? null,
    imageUrl: artworkUrl(attributes.artwork),
    url: attributes.url ?? null,
  };
};

const albumRef = (album: Album): AlbumRef | null => {
  const attributes = album.attributes;
  const title = attributes.name.trim();
  const artist = attributes.artistName.trim();

  if (title === "" || artist === "") return null;

  return {
    service: "apple-music",
    id: catalogId(album),
    upc: attributes.upc ?? null,
    title,
    artists: [artist],
    imageUrl: artworkUrl(attributes.artwork),
    url: attributes.url ?? null,
  };
};

const playlistRef = (playlist: Playlist): PlaylistRef => ({
  service: "apple-music",
  id: playlist.id,
  name: playlist.attributes.name,
  description: playlist.attributes.description?.standard ?? null,
  public: playlist.attributes.isPublic ?? null,
  // Apple has no separate collaborative flag; an editable playlist is one the
  // user owns or can write to.
  collaborative: null,
  ownedByUser: playlist.attributes.canEdit === true,
  trackCount:
    playlist.relationships?.tracks?.meta?.total ??
    playlist.relationships?.tracks?.data.length ??
    null,
  imageUrl: artworkUrl(playlist.attributes.artwork),
  url: playlist.attributes.url ?? null,
});

const libraryTrack = (song: Song): LibraryTrack | null => {
  const track = songRef(song);

  return track === null ? null : { track, addedAt: null };
};

/**
 * A `next` path is normally relative to the API host.
 *
 * Every request carries the developer token and the account's Music User
 * Token, so an absolute link is only followed when it stays on Apple's host;
 * a paginated response cannot redirect those credentials somewhere else.
 */
const nextPath = (next: string | null | undefined): string | null =>
  nextPathFor(next, apiBase);

const absolutePath = (path: string): string =>
  path.startsWith("http") ? path : `${apiBase}${path}`;

/** The parts of a request this service varies; named so callers stay typed. */
interface AppleRequestInit {
  readonly method?: string;
  readonly body?: string;
  readonly contentType?: string;
}

/** The attributes of a playlist this service creates. */
interface NewPlaylistAttributes {
  name: string;
  description?: string;
}

const absoluteRequest = (
  developerToken: string,
  musicUserToken: string,
  path: string,
  init: AppleRequestInit = {},
): Request => {
  const headers = new Headers({
    authorization: `Bearer ${developerToken}`,
    "music-user-token": musicUserToken,
  });

  if (init.contentType !== undefined) headers.set("content-type", init.contentType);

  return new Request(absolutePath(path), {
    method: init.method,
    body: init.body,
    headers,
  });
};

/** One item of the recent-tracks list, as the diff needs it. */
export interface RecentItem {
  /** Apple's song id; the stable key the previous poll stored. */
  readonly id: string;
  readonly durationMs: number | null;
}

export interface RecentDiffItem {
  readonly id: string;
  /** Index in the recent list, 0 being the newest. */
  readonly position: number;
  readonly playedAtMs: number;
}

export interface RecentDiff {
  readonly items: ReadonlyArray<RecentDiffItem>;
  /** The ids this poll saw, stored as the next cursor. */
  readonly cursor: string;
  readonly polledAtMs: number;
}

/**
 * How many leading items are new since the previous poll.
 *
 * The list is newest first, so a poll with new plays puts them at the front
 * and shifts the old window down. The old window is a suffix of the new one
 * (until it falls off the end), and matching that whole suffix is what makes
 * a replay of a song that was already in the window work: the replayed song
 * stays in the overlap instead of looking like the first known id at the top.
 *
 * For each candidate `newCount`, the ids that are not shifted into the new
 * prefix are the ids the previous window is expected to start with. The first
 * candidate whose shifted list starts with that expectation wins. When none
 * does (nothing overlaps, or this is the first poll) every item is new.
 */
const countNewItems = (
  previous: readonly string[],
  recent: readonly RecentItem[],
): number => {
  for (let newCount = 0; newCount <= recent.length; newCount += 1) {
    const shifted = new Set(
      recent.slice(0, newCount).map((item) => item.id),
    );
    const expected = previous.filter((id) => !shifted.has(id));
    const compared = Math.min(recent.length - newCount, expected.length);

    // Nothing to compare means this shift says nothing about an overlap.
    if (compared === 0) continue;

    let matches = true;

    for (let index = 0; index < compared; index += 1) {
      if (recent[newCount + index]?.id !== expected[index]) {
        matches = false;
        break;
      }
    }

    if (matches) return newCount;
  }

  return recent.length;
};

/**
 * Works out which recent tracks are new since the last poll.
 *
 * Everything before the matching overlap is new; the rest is the previous
 * window shifted down. When nothing overlaps (the user listened to more than
 * the whole list between polls, or this is the first poll) every item is
 * treated as new. Start times are estimated by walking back from the poll
 * time by each track's duration, so the list is ordered oldest-last and a
 * long play does not land on top of the next one.
 *
 * These timestamps are explicitly approximate; `sourcePlayId` includes the
 * poll time and position so two polls can never collapse into one another.
 */
export const diffRecent = (
  previous: readonly string[],
  recent: readonly RecentItem[],
  polledAtMs: number,
): RecentDiff => {
  const newCount = countNewItems(previous, recent);

  const items: RecentDiffItem[] = [];
  let endsAt = polledAtMs;

  for (let position = 0; position < newCount; position += 1) {
    const item = recent[position];

    if (item === undefined) break;

    const startedAt = endsAt - (item.durationMs ?? 0);

    items.push({ id: item.id, position, playedAtMs: startedAt });
    endsAt = startedAt;
  }

  return {
    items,
    cursor: JSON.stringify(recent.map((item) => item.id)),
    polledAtMs,
  };
};

const parseCursor = (cursor: string | null): readonly string[] => {
  if (cursor === null || cursor === "") return [];

  let parsed: unknown;

  try {
    parsed = JSON.parse(cursor);
  } catch {
    return [];
  }

  return Schema.is(Schema.Array(Schema.String))(parsed) ? parsed : [];
};

const recentSong = (song: Song): RecentItem => ({
  id: song.id,
  durationMs: song.attributes.durationInMillis ?? null,
});

/**
 * The in-process caches, all keyed by something that can change independently:
 * the developer token by its key material, the JWKS document by the clock, the
 * storefront by the user token, and the recent poll by nothing (the cursor is
 * in the database). Tests clear them between cases.
 */
let jwksCache: { readonly fetchedAtMs: number; readonly keys: ReadonlyArray<AppleJwk> } | null =
  null;

const storefrontCache = new Map<string, { readonly storefront: string; readonly expiresAtMs: number }>();

/** Clears every Apple cache; tests use it so cases cannot leak into each other. */
export const clearAppleCaches = (): void => {
  jwksCache = null;
  storefrontCache.clear();
  clearDeveloperTokenCache();
  clearAppleJwksKeyCache();
};

const tokenConfig = (bindings: AppleBindings): AppleDeveloperTokenConfig => ({
  teamId: bindings.APPLE_TEAM_ID,
  keyId: bindings.APPLE_KEY_ID,
  privateKey: bindings.APPLE_PRIVATE_KEY,
});

/**
 * Apple answers 403 for a Music User Token it will not accept, so both 401 and
 * 403 mean "ask the person to reconnect" (T15's capability notes).
 *
 * Apple Music has no incremental OAuth scopes: writes are authorised by the
 * Music User Token, not by a scope, so a named-scope failure cannot be fixed by
 * asking for another consent. It is converted here rather than reaching the
 * client as an empty scope list.
 */
const mapAuthFailures = <A>(
  effect: Effect.Effect<A, ServiceError>,
): Effect.Effect<A, ServiceError> =>
  effect.pipe(
    Effect.catchTag(
      "ServiceUpstreamError",
      (error): Effect.Effect<never, ServiceError> =>
        error.status === 403
          ? Effect.fail(
              new ServiceUnauthorized({
                service: "apple-music",
                message: error.message,
              }),
            )
          : Effect.fail(error),
    ),
    Effect.catchTag("ServiceScopeMissing", (error) =>
      Effect.fail(
        new ServiceUnauthorized({
          service: "apple-music",
          message: `Apple refused the call for its granted scopes: ${error.scopes.join(", ")}`,
        }),
      ),
    ),
  );

/**
 * A reader that follows Apple's `next` links one page at a time.
 *
 * `unfold` keeps only one page in memory, so a large library streams without
 * the Worker ever holding it whole.
 */
const paged = <A, B>(
  path: string,
  fetchPage: (path: string) => Effect.Effect<ApplePage<A>, ServiceError>,
  mapItem: (item: A) => B | null,
): Stream.Stream<ReadonlyArray<B>, ServiceError> =>
  Stream.unfold<string | null, ReadonlyArray<B>, ServiceError, never>(
    path,
    (current) =>
      current === null
        ? Effect.undefined
        : fetchPage(current).pipe(
            Effect.map(
              (page) =>
                [
                  page.data.flatMap((item) => {
                    const mapped = mapItem(item);

                    return mapped === null ? [] : [mapped];
                  }),
                  nextPath(page.next),
                ] as const,
            ),
          ),
  );

/** Turns a poll's new items into approximate plays. */
const historyPlays = (
  songs: ReadonlyArray<Song>,
  diff: RecentDiff,
): ReadonlyArray<HistoryPlay> =>
  diff.items.flatMap((entry) => {
    const song = songs[entry.position];

    if (song === undefined) return [];

    const track = songRef(song);

    if (track === null) return [];

    return [
      {
        track,
        playedAtMs: entry.playedAtMs,
        msPlayed: null,
        precision: "approx" as const,
        // The poll time and position make the id unique even when the same
        // song appears twice in one list; the app history import uses its own
        // source, so an exact export still wins dedupe.
        sourcePlayId: `apple:${song.id}:${diff.polledAtMs}:${entry.position}`,
      },
    ];
  });

const batches = <A>(items: readonly A[], size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const result: A[][] = [];

  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }

  return result;
};

/** Only tracks this service can address; a transfer can mix sources. */
const writableTracks = (tracks: readonly TrackRef[]): TrackRef[] =>
  tracks.filter((track) => track.service === "apple-music" && track.id !== "");

const writableAlbums = (albums: readonly AlbumRef[]): AlbumRef[] =>
  albums.filter((album) => album.service === "apple-music" && album.id !== "");

/**
 * Heavy rotation mixes albums, library albums, playlists and stations.
 *
 * Only the album-shaped items are rankings a top list can use; a playlist or
 * station has no artist name and is dropped rather than failing the page.
 */
const heavyRotationAlbums = (
  items: ReadonlyArray<HeavyRotationItem>,
): ReadonlyArray<AlbumRef> =>
  items.flatMap((item) => {
    if (item.type !== "albums" && item.type !== "library-albums") return [];

    const album = Option.getOrNull(
      Schema.decodeUnknownOption(Album)(item),
    );

    if (album === null) return [];

    const ref = albumRef(album);

    return ref === null ? [] : [ref];
  });

/**
 * Builds the Apple Music service for one set of bindings.
 *
 * A factory rather than a constant because the credentials and the limiter are
 * Worker bindings, and every request must go through the service's limiter.
 */
export const createAppleMusicService = (
  bindings: AppleBindings,
  options: AppleOptions = {},
): MusicService => {
  const now = options.now ?? Date.now;
  const upstream = Upstream.make(
    { UPSTREAM_LIMITER: bindings.UPSTREAM_LIMITER },
    options.upstream,
  );
  const signInConfig: AppleSignInConfig = {
    clientId: bindings.APPLE_CLIENT_ID,
    clientSecret: bindings.APPLE_CLIENT_SECRET,
  };

  const withUpstream = <A, E>(effect: Effect.Effect<A, E, Upstream>) =>
    effect.pipe(Effect.provideService(Upstream, upstream));

  const developerToken = (): Effect.Effect<string, ServiceUpstreamError> =>
    appleDeveloperToken(tokenConfig(bindings), now).pipe(
      Effect.map((issued) => issued.token),
      Effect.mapError(
        (error) =>
          new ServiceUpstreamError({
            service: "apple-music",
            status: null,
            message: `Apple developer token: ${error.message}`,
          }),
      ),
    );

  const getJson = <S extends Schema.ConstraintDecoder<unknown>>(
    connection: ServiceConnection,
    path: string,
    schema: S,
    priority: "interactive" | "sync" | "bulk",
  ): Effect.Effect<S["Type"], ServiceError> =>
    Effect.gen(function* () {
      const token = yield* developerToken();

      return yield* withUpstream(
        serviceFetch(
          "apple-music",
          absoluteRequest(token, connection.accessToken, path),
          { cost: 1, priority, schema },
        ),
      );
    }).pipe(mapAuthFailures);

  const sendJson = <S extends Schema.ConstraintDecoder<unknown>>(
    connection: ServiceConnection,
    path: string,
    body: unknown,
    schema: S,
    priority: "interactive" | "sync" | "bulk",
  ): Effect.Effect<S["Type"], ServiceError> =>
    Effect.gen(function* () {
      const token = yield* developerToken();

      return yield* withUpstream(
        serviceFetch(
          "apple-music",
          absoluteRequest(token, connection.accessToken, path, {
            method: "POST",
            contentType: "application/json",
            body: JSON.stringify(body),
          }),
          { cost: 1, priority, schema },
        ),
      );
    }).pipe(mapAuthFailures);

  const send = (
    connection: ServiceConnection,
    method: "POST" | "PUT",
    path: string,
    body: unknown,
    priority: "interactive" | "sync" | "bulk",
  ): Effect.Effect<void, ServiceError> =>
    Effect.gen(function* () {
      const token = yield* developerToken();
      const init: AppleRequestInit = { method };

      if (body !== undefined) {
        Object.assign(init, {
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      }

      yield* withUpstream(
        serviceRequest(
          "apple-music",
          absoluteRequest(token, connection.accessToken, path, init),
          { cost: 1, priority },
        ),
      );
    }).pipe(mapAuthFailures);

  const songPages = (
    connection: ServiceConnection,
    path: string,
  ): Stream.Stream<ReadonlyArray<Song>, ServiceError> =>
    paged(path, (current) => getJson(connection, current, SongPage, "sync"), (song) => song);

  const fetchRecent = (
    connection: ServiceConnection,
  ): Effect.Effect<ReadonlyArray<Song>, ServiceError> =>
    Effect.gen(function* () {
      const songs: Song[] = [];
      let path: string | null = `/v1/me/recent/played/tracks?limit=${recentPageSize}&offset=0`;

      while (path !== null && songs.length < recentMax) {
        const page = yield* getJson(connection, path, SongPage, "sync");

        songs.push(...page.data);

        if (page.data.length === 0) break;

        path = nextPath(page.next);
      }

      return songs.slice(0, recentMax);
    });

  const history: HistorySource = {
    precision: "approx",
    fetchSince: (connection, cursor) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          const songs = yield* fetchRecent(connection);
          const diff = diffRecent(
            parseCursor(cursor),
            songs.map(recentSong),
            now(),
          );

          return {
            plays: historyPlays(songs, diff),
            nextCursor: diff.cursor,
          } satisfies HistoryPage;
        }),
      ),
  };

  const heavyRotation = (connection: ServiceConnection) =>
    getJson(
      connection,
      "/v1/me/history/heavy-rotation?limit=10",
      HeavyRotationPage,
      "interactive",
    );

  const top: TopSource = {
    scope: "partial",
    top: (connection, query) =>
      query.kind !== "albums"
        ? Stream.empty
        : Stream.fromEffect(
            heavyRotation(connection).pipe(
              Effect.map((page) => ({
                items: heavyRotationAlbums(page.data)
                  .slice(0, Math.max(0, query.limit))
                  .map(
                    (album): TopItem => ({ kind: "album", album }),
                  ),
                nextOffset: null,
              })),
            ),
          ),
  };

  /** Loved library songs: the library list, filtered by a `value = 1` rating. */
  const likedTracks = (
    connection: ServiceConnection,
  ): Stream.Stream<ReadonlyArray<LibraryTrack>, ServiceError> =>
    songPages(connection, `/v1/me/library/songs?limit=${libraryPageSize}`).pipe(
      Stream.mapEffect(
        (songs) =>
          Effect.gen(function* () {
            if (songs.length === 0) return [];

            const ids = songs.map((song) => song.id);
            const ratings = yield* getJson(
              connection,
              `/v1/me/ratings/library-songs?ids=${ids.map(encodeURIComponent).join(",")}`,
              RatingPage,
              "sync",
            );
            const loved = new Set(
              ratings.data
                .filter((rating) => rating.attributes.value === 1)
                .map((rating) => rating.id),
            );

            return songs.flatMap((song) => {
              if (!loved.has(song.id)) return [];

              const entry = libraryTrack(song);

              return entry === null ? [] : [entry];
            });
          }),
        { concurrency: 1 },
      ),
    );

  const libraryRead: LibraryReader = {
    playlists: (connection) =>
      paged(
        `/v1/me/library/playlists?limit=${libraryPageSize}`,
        (path) => getJson(connection, path, PlaylistPage, "sync"),
        playlistRef,
      ),
    playlistItems: (connection, playlistId) =>
      songPages(
        connection,
        `/v1/me/library/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${libraryPageSize}`,
      ).pipe(
        Stream.map((songs) =>
          songs.flatMap((song) => {
            const entry = libraryTrack(song);

            return entry === null ? [] : [entry];
          }),
        ),
      ),
    likedTracks,
    savedAlbums: (connection) =>
      paged(
        `/v1/me/library/albums?limit=${libraryPageSize}`,
        (path) => getJson(connection, path, AlbumPage, "sync"),
        albumRef,
      ),
    // Apple has no followed-artist list in the library API (ARCHITECTURE §6.3).
    followedArtists: () =>
      Stream.fail(
        new ServiceNotSupported({
          service: "apple-music",
          capability: "followed artists",
        }),
      ),
  };

  const libraryWrite: LibraryWriter = {
    createPlaylist: (connection, playlist: NewPlaylist) => {
      const attributes: NewPlaylistAttributes = {
        name: playlist.name,
      };

      if (playlist.description !== undefined) {
        attributes.description = playlist.description;
      }

      return sendJson(
        connection,
        "/v1/me/library/playlists",
        {
          attributes,
          // Apple's create route accepts tracks in the same request, but the
          // shared writer adds them separately so a large list can resume in
          // batches (T20).
          relationships: { tracks: { data: [] } },
        },
        PlaylistPage,
        "interactive",
      ).pipe(
        Effect.flatMap((page) => {
          const created = page.data[0];

          return created === undefined
            ? Effect.fail(
                new ServiceUpstreamError({
                  service: "apple-music",
                  status: null,
                  message: "Apple did not return the playlist it created.",
                }),
              )
            : Effect.succeed(playlistRef(created));
        }),
      );
    },
    addToPlaylist: (connection, playlistId, tracks) =>
      Effect.forEach(
        batches(writableTracks(tracks), writeBatch),
        (group) =>
          send(
            connection,
            "POST",
            `/v1/me/library/playlists/${encodeURIComponent(playlistId)}/tracks`,
            {
              data: group.map((track) => ({
                id: track.id,
                // Apple distinguishes catalog and library ids; a track the
                // matcher found in the catalog is a `song`, one the user
                // already owns is a `library-song`.
                type: track.id.startsWith("i.") ? "library-songs" : "songs",
              })),
            },
            "sync",
          ),
        { concurrency: 1 },
      ).pipe(Effect.asVoid),
    likeTracks: (connection, tracks) =>
      Effect.forEach(
        writableTracks(tracks),
        (track) =>
          send(
            connection,
            "PUT",
            `/v1/me/ratings/${track.id.startsWith("i.") ? "library-songs" : "songs"}/${encodeURIComponent(track.id)}`,
            { type: "rating", attributes: { value: 1 } },
            "interactive",
          ),
        { concurrency: 1 },
      ).pipe(Effect.asVoid),
    saveAlbums: (connection, albums) =>
      Effect.forEach(
        batches(writableAlbums(albums), writeBatch),
        (group) => {
          const ids = group.map((album) => album.id).join(",");

          return send(
            connection,
            "POST",
            `/v1/me/library?ids[albums]=${encodeURIComponent(ids)}`,
            undefined,
            "sync",
          );
        },
        { concurrency: 1 },
      ).pipe(Effect.asVoid),
    followArtists: () =>
      Effect.fail(
        new ServiceNotSupported({
          service: "apple-music",
          capability: "followed artists",
        }),
      ),
  };

  const storefront = (
    connection: ServiceConnection,
  ): Effect.Effect<string, ServiceError> =>
    Effect.gen(function* () {
      const at = now();
      const cached = storefrontCache.get(connection.accessToken);

      if (cached !== undefined && cached.expiresAtMs > at) return cached.storefront;

      const page = yield* getJson(
        connection,
        "/v1/me/storefront",
        StorefrontPage,
        "interactive",
      );
      const value = page.data[0]?.id;

      if (value === undefined || value === "") {
        return yield* new ServiceUpstreamError({
          service: "apple-music",
          status: null,
          message: "Apple did not return a storefront for this account.",
        });
      }

      // One entry per user token; the map is bounded by clearing the expired
      // entries whenever it grows beyond a plausible number of active users.
      if (storefrontCache.size > 1_000) {
        for (const [key, entry] of storefrontCache) {
          if (entry.expiresAtMs <= at) storefrontCache.delete(key);
        }
      }

      storefrontCache.set(connection.accessToken, {
        storefront: value,
        expiresAtMs: at + 60 * 60 * 1000,
      });

      return value;
    });

  const catalog: Catalog = {
    supportsIsrc: true,
    byIsrc: (connection, isrc) =>
      Effect.gen(function* () {
        const sf = yield* storefront(connection);
        const page = yield* getJson(
          connection,
          `/v1/catalog/${encodeURIComponent(sf)}/songs?filter[isrc]=${encodeURIComponent(isrc)}&limit=1`,
          SongPage,
          "interactive",
        );
        const first = page.data[0];
        const track = first === undefined ? null : songRef(first);

        return track === null ? Option.none() : Option.some(track);
      }),
    search: (connection, query: CatalogQuery) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          const sf = yield* storefront(connection);
          const limit = Math.max(1, Math.min(searchLimitMax, query.limit ?? 10));
          const page = yield* getJson(
            connection,
            `/v1/catalog/${encodeURIComponent(sf)}/search?types=songs&term=${encodeURIComponent(query.text)}&limit=${limit}`,
            SongPage,
            "interactive",
          );

          return page.data.flatMap((song): TrackRef[] => {
            const track = songRef(song);

            return track === null ? [] : [track];
          });
        }),
      ),
  };

  /**
   * A Sign in with Apple token request. A rejected grant (`invalid_grant` or
   * `invalid_token`) means the person must sign in again, so it becomes
   * `ServiceUnauthorized` the way Spotify's token endpoint does. A rejected
   * client (`invalid_client`, `unauthorized_client`) is our key or client id,
   * not the user's authorization, so it stays an upstream failure.
   */
  const tokenRequest = (
    body: URLSearchParams,
  ): Effect.Effect<OAuthTokens, ServiceError> =>
    withUpstream(
      serviceFetch(
        "apple-music",
        new Request(appleTokenEndpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        }),
        {
          cost: 1,
          priority: "interactive",
          tokenEndpoint: true,
          schema: AppleTokenResponse,
        },
      ),
    ).pipe(
      Effect.map(
        (token): OAuthTokens => ({
          // The id_token is what proves the identity, and `identity` is the
          // next call; Apple's short-lived access token is not used for the
          // Music API (that needs the Music User Token, added later).
          accessToken: token.id_token,
          refreshToken: token.refresh_token ?? null,
          expiresInMs: null,
          scopes: [],
        }),
      ),
      Effect.catchTag(
        "ServiceUpstreamError",
        (error): Effect.Effect<never, ServiceError> =>
          (error.status === 400 ||
            error.status === 401 ||
            error.status === 403) &&
          !isClientCredentialFailure(error.message) &&
          isAuthorizationRejection(error.message)
            ? Effect.fail(
                new ServiceUnauthorized({
                  service: "apple-music",
                  message: error.message,
                }),
              )
            : Effect.fail(error),
      ),
    );

  const getJwks = (
    force: boolean,
  ): Effect.Effect<ReadonlyArray<AppleJwk>, ServiceError> =>
    Effect.gen(function* () {
      const at = now();

      if (!force && jwksCache !== null && at - jwksCache.fetchedAtMs < jwksTtlMs) {
        return jwksCache.keys;
      }

      const page = yield* withUpstream(
        serviceFetch("apple-music", new Request(appleJwksUrl), {
          cost: 1,
          priority: "interactive",
          schema: AppleJwks,
        }),
      );

      jwksCache = { fetchedAtMs: at, keys: page.keys };

      return page.keys;
    }).pipe(mapAuthFailures);

  const identity: OAuthProvider["identity"] = (
    idToken,
  ): Effect.Effect<ServiceIdentity, ServiceError> =>
    Effect.gen(function* () {
      const keys = yield* getJwks(false);
      const verified = yield* verifyAppleIdToken(idToken, signInConfig, keys, now()).pipe(
        Effect.catchTag("AppleIdentityInvalid", (error) =>
          error.reason === "unknown-key"
            ? getJwks(true).pipe(
                Effect.flatMap((fresh) =>
                  verifyAppleIdToken(idToken, signInConfig, fresh, now()),
                ),
              )
            : Effect.fail(error),
        ),
      );

      return appleIdentity(verified);
    }).pipe(
      Effect.catchTag("AppleIdentityInvalid", (error) =>
        Effect.fail(
          new ServiceUpstreamError({
            service: "apple-music",
            status: null,
            message: `Apple rejected the identity token: ${error.reason}`,
          }),
        ),
      ),
    );

  const auth: OAuthProvider = {
    // Sign in with Apple has no PKCE and no incremental OAuth scopes. Apple
    // Music writes are authorised by the Music User Token, not by a scope, so
    // the write set is empty and `ensureWriteScopes` has nothing to ask for.
    supportsPkce: false,
    scopes: { read: ["name", "email"], write: [] },
    authorizeUrl: ({ state, redirectUri, scopes }) =>
      appleAuthorizeUrl(signInConfig, { state, redirectUri, scopes }),
    exchangeCode: ({ code, redirectUri }) =>
      tokenRequest(appleTokenRequestBody(signInConfig, { code, redirectUri })),
    refresh: ({ refreshToken }) =>
      tokenRequest(appleRefreshRequestBody(signInConfig, refreshToken)),
    identity,
  };

  return defineMusicService({
    id: "apple-music",
    auth,
    history: Option.some(history),
    backfill: Option.none(),
    // Apple has no now-playing endpoint for third-party apps.
    nowPlaying: Option.none(),
    top: Option.some(top),
    libraryRead: Option.some(libraryRead),
    libraryWrite: Option.some(libraryWrite),
    catalog: Option.some(catalog),
  });
};

/**
 * Checks a Music User Token against Apple before it is stored.
 *
 * The route uses this so a token MusicKit handed back cannot sit on the account
 * looking healthy until the next sync discovers it is not. The storefront is
 * also useful to the Settings copy ("Apple Music · US").
 */
export const verifyMusicUserToken = (
  bindings: AppleBindings,
  musicUserToken: string,
  options: AppleOptions = {},
): Effect.Effect<{ readonly storefront: string }, ServiceError> =>
  Effect.gen(function* () {
    const now = options.now ?? Date.now;
    const upstream = Upstream.make(
      { UPSTREAM_LIMITER: bindings.UPSTREAM_LIMITER },
      options.upstream,
    );
    const token = yield* appleDeveloperToken(tokenConfig(bindings), now).pipe(
      Effect.map((issued) => issued.token),
      Effect.mapError(
        (error) =>
          new ServiceUpstreamError({
            service: "apple-music",
            status: null,
            message: `Apple developer token: ${error.message}`,
          }),
      ),
    );
    const page = yield* serviceFetch(
      "apple-music",
      absoluteRequest(token, musicUserToken, "/v1/me/storefront"),
      { cost: 1, priority: "interactive", schema: StorefrontPage },
    ).pipe(Effect.provideService(Upstream, upstream), mapAuthFailures);
    const storefront = page.data[0]?.id;

    if (storefront === undefined || storefront === "") {
      return yield* new ServiceUpstreamError({
        service: "apple-music",
        status: null,
        message: "Apple did not return a storefront for this token.",
      });
    }

    return { storefront };
  });
