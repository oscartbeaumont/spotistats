import { Effect, Option, Schema, Stream } from "effect";

import type { Priority } from "../../limiter/bucket";
import {
  Upstream,
  type LimiterSource,
  type UpstreamOptions,
} from "../../limiter/client";
import {
  isAuthorizationRejection,
  isClientCredentialFailure,
} from "~/lib/authorization";

import { defineMusicService } from "../capabilities";
import {
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "../errors";
import { nextPathFor, serviceFetch, serviceRequest } from "../http";
import type {
  Catalog,
  CatalogQuery,
  HistorySource,
  LibraryReader,
  LibraryWriter,
  MusicService,
  NewPlaylist,
  NowPlayingSource,
  OAuthProvider,
  OAuthTokens,
  ServiceConnection,
  ServiceIdentity,
  TopItem,
  TopPage,
  TopQuery,
  TopSource,
} from "../MusicService";
import type {
  AlbumRef,
  ArtistRef,
  HistoryPlay,
  LibraryTrack,
  NowPlaying,
  PlaylistRef,
  TrackRef,
} from "../model";
import {
  Album,
  AlbumSearch,
  type Artist,
  ArtistBatch,
  ArtistSearch,
  CurrentlyPlaying,
  FollowedArtists,
  Playlist,
  PlaylistEntries,
  Playlists,
  Profile,
  RecentlyPlayed,
  SavedAlbumEntries,
  SavedTrackEntries,
  TopArtists,
  TopTracks,
  Track,
  TrackSearch,
  TokenResponse,
  type Paged,
  type PlaylistEntry,
} from "./schemas";
import { normalise } from "~/lib/matching";

/**
 * The Spotify Web API behind the shared music-service interface (T12).
 *
 * Everything the old browser client used to do lives here now: the browser
 * never holds a Spotify token, never calls api.spotify.com and never sees a
 * token response. The service is built with the application's credentials and
 * the limiter binding, so a call cannot skip the shared rate limit.
 *
 * The docs changed in February 2026: saving tracks and albums and following
 * artists now go through `PUT /me/library` (40 URIs per request), the old
 * `/me/tracks` and `/me/albums` save routes and the
 * `PUT /me/following` route are gone, and playlist items moved from
 * `/tracks` to `/items`. Playlist contents are only returned for playlists
 * the user owns or collaborates on; that is now a Spotify rule, not a route
 * choice. A followed playlist is therefore left out of the library read
 * entirely: offering it as a transfer source would fail on its first item,
 * halfway through a job.
 */

const apiBase = "https://api.spotify.com/v1";
const apiOrigin = new URL(apiBase).origin;
const authorizeEndpoint = "https://accounts.spotify.com/authorize";
const tokenEndpoint = "https://accounts.spotify.com/api/token";

/** The scopes sign-in and history sync ask for (ARCHITECTURE §6.3). */
export const spotifyReadScopes = [
  "user-read-email",
  "user-read-private",
  "user-read-recently-played",
  "user-top-read",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
  "user-follow-read",
  // Rewind plays the period's top tracks in the browser (T35). Both are read
  // scopes: the Web Playback SDK needs `streaming`, and starting playback on
  // the browser device needs `user-modify-playback-state`.
  "streaming",
  "user-modify-playback-state",
] as const;

/** The scopes Rewind's browser player cannot work without. */
export const spotifyPlaybackScopes = [
  "streaming",
  "user-modify-playback-state",
] as const;

/** The scopes a transfer or restore asks for incrementally. */
export const spotifyWriteScopes = [
  "playlist-modify-private",
  "playlist-modify-public",
  "user-library-modify",
  "user-follow-modify",
  "ugc-image-upload",
] as const;

const scopes = {
  read: spotifyReadScopes,
  write: spotifyWriteScopes,
};

/** How long a now-playing answer is reused for one identity. */
const nowPlayingTtlMs = 10_000;

/** Spotify's per-request limits, from the current Web API docs. */
const playlistItemBatch = 100;
const libraryBatch = 40;
const maxPageSize = 50;

/**
 * Spotify lowered `GET /search`'s maximum `limit` from 50 to 10 (default 5)
 * in the February 2026 API changes. A larger value is rejected by the current
 * docs, so search clamps separately from the 50-row list pages.
 */
const searchLimitMax = 10;

interface NowPlayingCacheEntry {
  readonly value: Option.Option<NowPlaying>;
  readonly expiresAt: number;
}

/**
 * The 10-second now-playing cache is per Worker isolate, not per request: a
 * page polled repeatedly should not spend a Spotify call each time. The key is
 * the connection id so two linked Spotify identities do not share an answer.
 */
const nowPlayingCache = new Map<string, NowPlayingCacheEntry>();

/**
 * The cache is only useful for ten seconds, so an identity that stops polling
 * must not stay in the isolate's memory forever. The map is pruned once it
 * grows past a plausible number of concurrently active listeners; expired
 * entries from quiet accounts are then dropped in one pass.
 */
const nowPlayingCacheLimit = 1_000;

const pruneNowPlayingCache = (at: number): void => {
  for (const [identityId, entry] of nowPlayingCache) {
    if (entry.expiresAt <= at) nowPlayingCache.delete(identityId);
  }
};

/** Clears the in-memory cache; tests use it so one case cannot leak into another. */
export const clearSpotifyCaches = (): void => {
  nowPlayingCache.clear();
};

/** The bindings and limiter the service needs to reach Spotify. */
export interface SpotifyBindings extends LimiterSource {
  readonly SPOTIFY_CLIENT_ID: string;
  readonly SPOTIFY_CLIENT_SECRET: string;
}

export interface SpotifyOptions {
  /** Injected in tests so the now-playing cache has a controllable clock. */
  readonly now?: () => number;
  /** Injected in tests so a 429 retry does not spend wall time. */
  readonly upstream?: UpstreamOptions;
}

const imageUrl = (
  images: ReadonlyArray<{ readonly url: string }> | null | undefined,
): string | null => images?.[0]?.url ?? null;

const artistNames = (
  artists: ReadonlyArray<{ readonly name: string }> | null | undefined,
): string[] => (artists ?? []).map((artist) => artist.name).filter((name) => name.trim() !== "");

const artistRef = (artist: Artist): ArtistRef | null => {
  if (!artist.id) return null;

  return {
    service: "spotify",
    id: artist.id,
    name: artist.name,
    imageUrl: imageUrl(artist.images),
    url: artist.external_urls?.spotify ?? null,
  };
};

const albumRef = (album: Album): AlbumRef | null => {
  if (!album.id) return null;

  return {
    service: "spotify",
    id: album.id,
    upc: album.external_ids?.upc ?? null,
    title: album.name,
    artists: artistNames(album.artists),
    imageUrl: imageUrl(album.images),
    url: album.external_urls?.spotify ?? null,
  };
};

/**
 * A track from the normalised model, or `null` for a local file or an entry
 * Spotify returned without an id. Such a play cannot be stored, because the
 * model identifies a track by the service's id and a made-up one would never
 * dedupe against the same track from another source.
 */
const trackRef = (track: Track): TrackRef | null => {
  if (track.type !== undefined && track.type !== null && track.type !== "track") {
    return null;
  }

  if (!track.id || track.id === "" || track.name.trim() === "") return null;

  return {
    service: "spotify",
    id: track.id,
    isrc: track.external_ids?.isrc ?? null,
    title: track.name,
    artists: artistNames(track.artists),
    artistRefs: (track.artists ?? []).flatMap((artist) => {
      const ref = artistRef(artist);

      return ref === null ? [] : [ref];
    }),
    album: track.album?.name ?? null,
    durationMs: track.duration_ms ?? null,
    imageUrl: imageUrl(track.album?.images),
    url: track.external_urls?.spotify ?? null,
  };
};

const decodedTrack = (value: Schema.Json | null | undefined): Track | null =>
  value === null || value === undefined
    ? null
    : Option.getOrNull(Schema.decodeUnknownOption(Track)(value));

const decodedAlbum = (value: Schema.Json | null | undefined): Album | null =>
  value === null || value === undefined
    ? null
    : Option.getOrNull(Schema.decodeUnknownOption(Album)(value));

const playlistRef = (
  playlist: Playlist,
  externalUserId: string,
): PlaylistRef => ({
  service: "spotify",
  id: playlist.id,
  name: playlist.name,
  description: playlist.description ?? null,
  public: playlist.public ?? null,
  collaborative: playlist.collaborative ?? null,
  ownedByUser: playlist.owner?.id === externalUserId,
  trackCount: playlist.items?.total ?? playlist.tracks?.total ?? null,
  imageUrl: imageUrl(playlist.images),
  url: playlist.external_urls?.spotify ?? null,
});

/**
 * The track on a playlist row. Spotify returns `item` on the current route and
 * `track` on older responses (and on the deprecated route), so both are
 * decoded; a podcast episode, a local file or a removed row is skipped rather
 * than failing the page.
 */
const playlistEntryTrack = (entry: PlaylistEntry): TrackRef | null => {
  if (entry.is_local === true) return null;

  const track = decodedTrack(entry.item) ?? decodedTrack(entry.track);

  if (track === null || track.is_local === true) return null;

  return trackRef(track);
};

const savedTrack = (entry: {
  readonly track?: Schema.Json | null;
  readonly item?: Schema.Json | null;
  readonly is_local?: boolean;
  readonly added_at?: string | null;
}): LibraryTrack | null => {
  if (entry.is_local === true) return null;

  const track = decodedTrack(entry.track) ?? decodedTrack(entry.item);

  if (track === null || track.is_local === true) return null;

  const ref = trackRef(track);

  return ref === null ? null : { track: ref, addedAt: entry.added_at ?? null };
};

const savedAlbum = (entry: {
  readonly album?: Schema.Json | null;
}): AlbumRef | null => {
  const album = decodedAlbum(entry.album);

  return album === null ? null : albumRef(album);
};

/** Splits items into the largest batches the upstream accepts. */
const batch = <A>(items: readonly A[], size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const batches: A[][] = [];

  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }

  return batches;
};

/** The next URL of an offset-paged response, including when `next` is omitted. */
const nextPageUrl = (current: string, page: Paged<unknown>): string | null => {
  // A link Spotify supplies is only followed on Spotify's own origin. Anything
  // else ends the read rather than handing the access token to another host.
  if (page.next !== undefined && page.next !== null) {
    return nextPathFor(page.next, apiOrigin);
  }

  // Some list responses omit `next` but still carry the envelope. Deriving the
  // next page keeps pagination working for a fixture or a future response
  // shape that drops the convenience field.
  if (
    page.total === undefined ||
    page.limit === undefined ||
    page.offset === undefined ||
    page.items.length === 0
  ) {
    return null;
  }

  const nextOffset = page.offset + page.items.length;

  if (nextOffset >= page.total) return null;

  const url = new URL(current, apiOrigin);
  url.searchParams.set("offset", String(nextOffset));

  return url.toString();
};

const topRange = {
  "4weeks": "short_term",
  "6months": "medium_term",
  alltime: "long_term",
} as const;

/** The one currently-playing answer behind both cache writes and reads. */
const currentlyPlaying = (
  playback: CurrentlyPlaying | null,
): Option.Option<NowPlaying> => {
  if (playback === null) return Option.none();

  const type = playback.currently_playing_type;

  if (type !== undefined && type !== null && type !== "track") {
    return Option.none();
  }

  const track = decodedTrack(playback.item);

  if (track === null) return Option.none();

  const ref = trackRef(track);

  if (ref === null) return Option.none();

  return Option.some({
    track: ref,
    progressMs: playback.progress_ms ?? null,
    isPlaying: playback.is_playing ?? false,
  });
};

/**
 * Resolves a path against Spotify's API.
 *
 * Relative paths are the ones this service builds. An absolute link (a
 * paginated response's `next`) is only accepted on Spotify's origin; an
 * off-origin one falls back to the origin root so the bearer token is never
 * sent elsewhere.
 */
const apiUrl = (path: string): string =>
  path.startsWith("http://") || path.startsWith("https://")
    ? (nextPathFor(path, apiOrigin) ?? `${apiOrigin}/`)
    : `${apiBase}${path}`;

const authorizedRequest = (
  accessToken: string,
  path: string,
  init: { readonly method?: "GET" | "POST" | "PUT"; readonly body?: unknown } = {},
): Request => {
  const headers = new Headers({
    authorization: `Bearer ${accessToken}`,
  });
  const body =
    init.body === undefined ? undefined : JSON.stringify(init.body);

  if (body !== undefined) headers.set("content-type", "application/json");

  return new Request(apiUrl(path), {
    method: init.method ?? "GET",
    headers,
    body,
  });
};

const readJson = (
  response: Response,
): Effect.Effect<Schema.Json, ServiceUpstreamError> =>
  Effect.tryPromise({
    // SAFETY: `Response.json()` resolves with `JSON.parse`'s output, which is
    // JSON by construction; a malformed body rejects instead of resolving.
    try: () => response.json<Schema.Json>(),
    catch: (cause) =>
      new ServiceUpstreamError({
        service: "spotify",
        status: response.status,
        message: `Spotify returned an unreadable body: ${String(cause)}`,
      }),
  });

const decodeToken = (
  body: Schema.Json,
): Effect.Effect<TokenResponse, ServiceUpstreamError> =>
  Schema.decodeUnknownEffect(TokenResponse)(body).pipe(
    Effect.mapError(
      (error) =>
        new ServiceUpstreamError({
          service: "spotify",
          status: null,
          message: `Unexpected Spotify token response: ${error.message}`,
        }),
    ),
  );

const topPath = (
  kind: "tracks" | "artists",
  query: TopQuery,
  limit: number,
  offset: number,
): string => {
  const url = new URL(`${apiBase}/me/top/${kind}`);

  url.searchParams.set("time_range", topRange[query.range]);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));

  return url.toString();
};

const spotifyUris = (
  kind: "track" | "album" | "artist",
  refs: ReadonlyArray<{ readonly service: string; readonly id: string }>,
): string[] =>
  refs.flatMap((ref) =>
    ref.service === "spotify" && ref.id !== ""
      ? [`spotify:${kind}:${ref.id}`]
      : [],
  );

const runBatches = <A>(
  items: readonly A[],
  size: number,
  run: (group: ReadonlyArray<A>) => Effect.Effect<void, ServiceError>,
): Effect.Effect<void, ServiceError> =>
  Effect.forEach(batch(items, size), run, { concurrency: 1 }).pipe(
    Effect.asVoid,
  );

/** `PUT /me/library` documents its 40 URIs as a comma-separated query value. */
const libraryPath = (uris: readonly string[]): string =>
  `/me/library?${new URLSearchParams({ uris: uris.join(",") }).toString()}`;

const searchPath = (text: string, limit: number): string => {
  const url = new URL(`${apiBase}/search`);

  url.searchParams.set("type", "track");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("q", text);

  return url.toString();
};

/** `GET /v1/artists?ids=` takes at most 50 ids per call. */
const artistsBatchLimit = 50;

const artistsPath = (ids: readonly string[]): string =>
  `/artists?ids=${ids.map((id) => encodeURIComponent(id)).join(",")}`;

const catalogSearchPath = (
  type: "album" | "artist",
  text: string,
  limit: number,
): string => {
  const url = new URL(`${apiBase}/search`);

  url.searchParams.set("type", type);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("q", text);

  return url.toString();
};

/**
 * Builds the Spotify service for one set of bindings.
 *
 * A factory rather than a module constant because the application's client id
 * and secret are Worker bindings, and the limiter is a Durable Object the
 * service must address by the binding it was given.
 */
export const createSpotifyService = (
  bindings: SpotifyBindings,
  options: SpotifyOptions = {},
): MusicService => {
  const now = options.now ?? Date.now;
  const upstream = Upstream.make(
    { UPSTREAM_LIMITER: bindings.UPSTREAM_LIMITER },
    options.upstream,
  );
  const basicAuth = btoa(
    `${bindings.SPOTIFY_CLIENT_ID}:${bindings.SPOTIFY_CLIENT_SECRET}`,
  );

  interface CallOptions {
    readonly priority: Priority;
    readonly scopes?: readonly string[];
  }

  /** Runs a call under the shared limiter; every upstream request goes through it. */
  const withUpstream = <A, E>(effect: Effect.Effect<A, E, Upstream>) =>
    effect.pipe(Effect.provideService(Upstream, upstream));

  const getJson = <S extends Schema.ConstraintDecoder<unknown>>(
    accessToken: string,
    path: string,
    schema: S,
    call: CallOptions,
  ): Effect.Effect<S["Type"], ServiceError> =>
    withUpstream(
      serviceFetch("spotify", authorizedRequest(accessToken, path), {
        cost: 1,
        priority: call.priority,
        scopes: call.scopes ?? scopes.read,
        schema,
      }),
    );

  const postJson = <S extends Schema.ConstraintDecoder<unknown>>(
    accessToken: string,
    path: string,
    body: unknown,
    schema: S,
    call: CallOptions,
  ): Effect.Effect<S["Type"], ServiceError> =>
    withUpstream(
      serviceFetch(
        "spotify",
        authorizedRequest(accessToken, path, { method: "POST", body }),
        {
          cost: 1,
          priority: call.priority,
          scopes: call.scopes ?? scopes.write,
          schema,
        },
      ),
    );

  const send = (
    accessToken: string,
    method: "POST" | "PUT",
    path: string,
    body: unknown,
    call: CallOptions,
  ): Effect.Effect<void, ServiceError> =>
    withUpstream(
      serviceRequest(
        "spotify",
        authorizedRequest(accessToken, path, { method, body }),
        {
          cost: 1,
          priority: call.priority,
          scopes: call.scopes ?? scopes.write,
        },
      ),
    ).pipe(Effect.asVoid);

  /**
   * A token-endpoint call. Its failures are different from an API call's: a
   * rejected grant is the user's authorization ending, not a malformed
   * request, so it becomes `ServiceUnauthorized`. Only the two grant codes
   * count as that. `invalid_client` and `unauthorized_client` are the
   * application's own credentials being rejected, which a user's reconnect
   * cannot fix, so they (and an unrecognised body) stay upstream failures. The
   * limiter's 429 retry still applies.
   */
  const tokenRequest = (
    body: URLSearchParams,
  ): Effect.Effect<OAuthTokens, ServiceError> =>
    Effect.gen(function* () {
      const response = yield* withUpstream(
        serviceRequest(
          "spotify",
          new Request(tokenEndpoint, {
            method: "POST",
            headers: {
              authorization: `Basic ${basicAuth}`,
              "content-type": "application/x-www-form-urlencoded",
            },
            body,
          }),
          { cost: 1, priority: "interactive", tokenEndpoint: true },
        ),
      );
      const json = yield* readJson(response);
      const token = yield* decodeToken(json);

      return {
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? null,
        expiresInMs:
          token.expires_in === undefined || token.expires_in === null
            ? null
            : token.expires_in * 1000,
        scopes: (token.scope ?? "").split(" ").filter((scope) => scope !== ""),
      } satisfies OAuthTokens;
    }).pipe(
      Effect.catchTags({
        ServiceUpstreamError: (error) =>
          (error.status === 400 || error.status === 401 || error.status === 403) &&
          !isClientCredentialFailure(error.message) &&
          isAuthorizationRejection(error.message)
            ? Effect.fail(
                new ServiceUnauthorized({
                  service: "spotify",
                  message: error.message,
                }),
              )
            : Effect.fail(error),
        ServiceScopeMissing: (error) =>
          Effect.fail(
            new ServiceUnauthorized({
              service: "spotify",
              message: `Spotify rejected the token request: ${error.scopes.join(", ")}`,
            }),
          ),
      }),
    );

  const auth: OAuthProvider = {
    // Spotify's application is a confidential client; it authenticates the
    // token endpoint with its secret, so the PKCE verifier adds no protection.
    supportsPkce: false,
    scopes,
    authorizeUrl: ({ state, redirectUri, scopes: requested, forceConsent }) => {
      const url = new URL(authorizeEndpoint);

      url.searchParams.set("client_id", bindings.SPOTIFY_CLIENT_ID);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("scope", requested.join(" "));

      if (forceConsent === true) url.searchParams.set("show_dialog", "true");

      return url.toString();
    },
    exchangeCode: ({ code, redirectUri }) =>
      tokenRequest(
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
        }),
      ),
    refresh: ({ refreshToken }) =>
      tokenRequest(
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      ),
    identity: (accessToken) =>
      getJson(accessToken, "/me", Profile, {
        priority: "interactive",
        scopes: ["user-read-email", "user-read-private"],
      }).pipe(
        Effect.map((profile): ServiceIdentity => {
          // /me carries an address but no word on whether Spotify verified
          // it. A Spotify account cannot be active without a confirmed
          // address (sign-up verifies it before the account works), so a
          // non-empty address is treated as verified and an absent one as
          // not.
          const email = profile.email ?? null;
          const verified = email !== null && email.trim() !== "";

          return {
            externalUserId: profile.id,
            displayName: profile.display_name ?? null,
            email,
            emailVerified: verified,
            avatarUrl: imageUrl(profile.images),
          };
        }),
      ),
  };

  /**
   * Incremental history. With no cursor Spotify returns the most recent 50
   * plays and no older pages are followed: full history is a file import, and
   * paging backwards here would re-read the same window on every boot. With a
   * cursor the response's forward `next` pages are followed.
   *
   * Spotify returns the newest play first and pages towards older ones, so
   * every page reports the newest timestamp seen so far rather than its own
   * page's newest. The consumer stores the cursor from each page it reads, and
   * the last page is the oldest: without the running maximum a multi-page sync
   * would save a cursor that goes backwards and re-read the same window.
   */
  const fetchSince: HistorySource["fetchSince"] = (connection, cursor) => {
    const first = new URL(`${apiBase}/me/player/recently-played`);
    const after = cursor === null ? null : Number(cursor);
    // A cursor from an older build or a hand-edited row must not send the
    // request without `after` and then follow the backwards pages the API
    // returns for an unbounded first page.
    const incremental =
      after !== null && Number.isFinite(after) && after >= 0;

    first.searchParams.set("limit", String(maxPageSize));

    if (incremental) first.searchParams.set("after", String(after));

    return Stream.paginate(
      { path: first.toString(), newest: incremental ? after : null },
      (state) =>
        Effect.gen(function* () {
          const page = yield* getJson(
            connection.accessToken,
            state.path,
            RecentlyPlayed,
            {
              priority: "sync",
              scopes: ["user-read-recently-played"],
            },
          );
          const plays: HistoryPlay[] = [];
          const endedAt: number[] = [];

          for (const item of page.items) {
            const track = item.track ?? null;
            const ref = track === null ? null : trackRef(track);
            const ended = Date.parse(item.played_at);

            if (ref === null || !Number.isFinite(ended)) continue;

            const duration = track?.duration_ms ?? null;

            endedAt.push(ended);
            plays.push({
              track: ref,
              // Spotify's timestamp is when the track finished; the UserStore
              // dedupes on start times, so subtract the duration when known.
              playedAtMs: duration === null ? ended : ended - duration,
              precision: "exact",
              sourcePlayId: `${ref.id}:${ended}`,
            });
          }

          const newest = endedAt.reduce<number | null>(
            (max, ended) => (max === null || ended > max ? ended : max),
            state.newest,
          );
          const nextCursor = newest === null ? null : String(newest);
          const next = incremental ? nextPathFor(page.next, apiOrigin) : null;

          return [
            [{ plays, nextCursor }],
            next === null || next === state.path
              ? Option.none()
              : Option.some({ path: next, newest }),
          ] as const;
        }),
    );
  };

  const nowPlaying: NowPlayingSource["nowPlaying"] = (connection) =>
    Effect.gen(function* () {
      const at = now();
      const cached = nowPlayingCache.get(connection.identityId);

      if (cached !== undefined && cached.expiresAt > at) {
        return cached.value;
      }

      if (nowPlayingCache.size >= nowPlayingCacheLimit) {
        pruneNowPlayingCache(at);
      }

      const playback = yield* getJson(
        connection.accessToken,
        "/me/player/currently-playing",
        Schema.NullOr(CurrentlyPlaying),
        { priority: "interactive", scopes: ["user-read-currently-playing"] },
      );
      const value = currentlyPlaying(playback);

      nowPlayingCache.set(connection.identityId, {
        value,
        expiresAt: at + nowPlayingTtlMs,
      });

      return value;
    });

  const top: TopSource["top"] = (connection, query) => {
    if (query.limit <= 0) return Stream.empty;

    // `limit` is a page size, not a total: one request is made and its
    // `nextOffset` tells the caller where a following page would start.
    // Spotify's own `total` and a short page are the only evidence that the
    // ranking is exhausted; without them the caller keeps asking.
    const offset = query.offset ?? 0;
    const limit = Math.min(maxPageSize, query.limit);

    // Spotify has no top-albums endpoint, so albums are the distinct albums of
    // the top tracks in the same window.
    const source = query.kind === "artists" ? "artists" : "tracks";

    return Stream.fromEffect(
      getJson(
        connection.accessToken,
        topPath(source, query, limit, offset),
        query.kind === "artists" ? TopArtists : TopTracks,
        { priority: "interactive", scopes: ["user-top-read"] },
      ).pipe(
        Effect.map((page) => {
          const items: TopItem[] = [];

          if (query.kind === "artists") {
            for (const artist of page.items as ReadonlyArray<Artist>) {
              const ref = artistRef(artist);

              if (ref !== null) items.push({ kind: "artist", artist: ref });
            }
          } else if (query.kind === "albums") {
            const seen = new Set<string>();

            for (const track of page.items as ReadonlyArray<Track>) {
              const album =
                track.album === undefined || track.album === null
                  ? null
                  : albumRef(track.album);

              if (album === null || seen.has(album.id)) continue;

              seen.add(album.id);
              items.push({ kind: "album", album });
            }
          } else {
            for (const track of page.items as ReadonlyArray<Track>) {
              const ref = trackRef(track);

              if (ref !== null) items.push({ kind: "track", track: ref });
            }
          }

          const fetched = page.items.length;
          const nextOffset = offset + fetched;
          const exhausted =
            fetched < limit ||
            (page.total !== undefined && nextOffset >= page.total);

          return {
            items,
            nextOffset: exhausted ? null : nextOffset,
          } satisfies TopPage;
        }),
      ),
    );
  };

  /** One offset-paged read, mapped page by page. */
  const pagedRead = <A, B>(
    connection: ServiceConnection,
    first: string,
    schema: Schema.ConstraintDecoder<Paged<A>>,
    map: (item: A) => B | null,
    call: CallOptions,
  ): Stream.Stream<ReadonlyArray<B>, ServiceError> =>
    Stream.paginate(first, (path) =>
      Effect.gen(function* () {
        const page = yield* getJson(
          connection.accessToken,
          path,
          schema,
          call,
        );
        const items: B[] = [];

        for (const item of page.items) {
          const mapped = map(item);

          if (mapped !== null) items.push(mapped);
        }

        const next = nextPageUrl(path, page);

        return [
          [items],
          next === null || next === path
            ? Option.none()
            : Option.some(next),
        ] as const;
      }),
    );

  const libraryRead: LibraryReader = {
    playlists: (connection) =>
      pagedRead(
        connection,
        "/me/playlists?limit=50",
        Playlists,
        (playlist) => {
          const ref = playlistRef(playlist, connection.externalUserId);

          // Spotify only returns playlist contents to its owner or a
          // collaborator. A followed playlist is kept out of the library
          // entirely rather than offered as a source whose items would fail.
          return ref.ownedByUser || ref.collaborative === true ? ref : null;
        },
        {
          priority: "sync",
          scopes: ["playlist-read-private", "playlist-read-collaborative"],
        },
      ),
    // Following a playlist does not grant read access on any route.
    playlistItems: (connection, playlistId) =>
      pagedRead(
        connection,
        `/playlists/${encodeURIComponent(playlistId)}/items?limit=50`,
        PlaylistEntries,
        (entry) => {
          const track = playlistEntryTrack(entry);

          return track === null
            ? null
            : { track, addedAt: entry.added_at ?? null };
        },
        {
          priority: "sync",
          scopes: ["playlist-read-private", "playlist-read-collaborative"],
        },
      ),
    likedTracks: (connection) =>
      pagedRead(
        connection,
        "/me/tracks?limit=50",
        SavedTrackEntries,
        savedTrack,
        { priority: "sync", scopes: ["user-library-read"] },
      ),
    savedAlbums: (connection) =>
      pagedRead(
        connection,
        "/me/albums?limit=50",
        SavedAlbumEntries,
        savedAlbum,
        { priority: "sync", scopes: ["user-library-read"] },
      ),
    followedArtists: (connection) =>
      Stream.paginate(
        "/me/following?type=artist&limit=50",
        (path) =>
          Effect.gen(function* () {
            const page = yield* getJson(
              connection.accessToken,
              path,
              FollowedArtists,
              { priority: "sync", scopes: ["user-follow-read"] },
            );
            const artists: ArtistRef[] = [];

            for (const artist of page.artists.items) {
              const ref = artistRef(artist);

              if (ref !== null) artists.push(ref);
            }

            const cursor = page.artists.cursors?.after ?? null;
            const supplied = page.artists.next ?? null;
            const next =
              supplied !== null
                ? nextPathFor(supplied, apiOrigin)
                : cursor === null || page.artists.items.length < maxPageSize
                  ? null
                  : `/me/following?type=artist&limit=50&after=${encodeURIComponent(cursor)}`;

            return [
              [artists],
              next === null || next === path
                ? Option.none()
                : Option.some(next),
            ] as const;
          }),
      ),
    // One request per list instead of paging the whole thing: the totals are
    // what a transfer's category counts need, and a heavy library is minutes
    // of pages otherwise.
    counts: (connection) =>
      Effect.all(
        {
          likedTracks: getJson(
            connection.accessToken,
            "/me/tracks?limit=1",
            SavedTrackEntries,
            { priority: "sync", scopes: ["user-library-read"] },
          ),
          savedAlbums: getJson(
            connection.accessToken,
            "/me/albums?limit=1",
            SavedAlbumEntries,
            { priority: "sync", scopes: ["user-library-read"] },
          ),
          followedArtists: getJson(
            connection.accessToken,
            "/me/following?type=artist&limit=1",
            FollowedArtists,
            { priority: "sync", scopes: ["user-follow-read"] },
          ),
        },
        { concurrency: 3 },
      ).pipe(
        Effect.map(({ likedTracks, savedAlbums, followedArtists }) => ({
          likedTracks: likedTracks.total ?? null,
          savedAlbums: savedAlbums.total ?? null,
          followedArtists: followedArtists.artists.total ?? null,
        })),
      ),
  };

  const libraryWrite: LibraryWriter = {
    createPlaylist: (connection, playlist: NewPlaylist) =>
      postJson(
        connection.accessToken,
        "/me/playlists",
        {
          name: playlist.name,
          public: playlist.public ?? false,
          collaborative: false,
          // `JSON.stringify` omits an undefined description, so this is the
          // same request as leaving the field out entirely.
          description: playlist.description,
        },
        Playlist,
        {
          priority: "bulk",
          scopes: ["playlist-modify-private", "playlist-modify-public"],
        },
      ).pipe(
        Effect.map(
          (created): PlaylistRef => ({
            service: "spotify",
            id: created.id,
            name: created.name,
            description: created.description ?? null,
            public: created.public ?? playlist.public ?? false,
            collaborative: created.collaborative ?? false,
            ownedByUser: true,
            trackCount: created.items?.total ?? created.tracks?.total ?? 0,
            imageUrl: imageUrl(created.images),
            url: created.external_urls?.spotify ?? null,
          }),
        ),
      ),
    addToPlaylist: (connection, playlistId, tracks) =>
      runBatches(tracks, playlistItemBatch, (group) => {
        const uris = spotifyUris("track", group);

        return uris.length === 0
          ? Effect.void
          : send(
              connection.accessToken,
              "POST",
              `/playlists/${encodeURIComponent(playlistId)}/items`,
              { uris },
              {
                priority: "bulk",
                scopes: [
                  "playlist-modify-private",
                  "playlist-modify-public",
                ],
              },
            );
      }),
    likeTracks: (connection, tracks) =>
      runBatches(tracks, libraryBatch, (group) => {
        const uris = spotifyUris("track", group);

        return uris.length === 0
          ? Effect.void
          : send(
              connection.accessToken,
              "PUT",
              libraryPath(uris),
              undefined,
              { priority: "bulk", scopes: ["user-library-modify"] },
            );
      }),
    saveAlbums: (connection, albums) =>
      runBatches(albums, libraryBatch, (group) => {
        const uris = spotifyUris("album", group);

        return uris.length === 0
          ? Effect.void
          : send(
              connection.accessToken,
              "PUT",
              libraryPath(uris),
              undefined,
              { priority: "bulk", scopes: ["user-library-modify"] },
            );
      }),
    followArtists: (connection, artists) =>
      runBatches(artists, libraryBatch, (group) => {
        const uris = spotifyUris("artist", group);

        return uris.length === 0
          ? Effect.void
          : send(
              connection.accessToken,
              "PUT",
              libraryPath(uris),
              undefined,
              { priority: "bulk", scopes: ["user-follow-modify"] },
            );
      }),
  };

  const searchTracks = (
    connection: ServiceConnection,
    text: string,
    limit: number,
  ): Effect.Effect<ReadonlyArray<TrackRef>, ServiceError> =>
    getJson(
      connection.accessToken,
      searchPath(text, limit),
      TrackSearch,
      { priority: "interactive" },
    ).pipe(
      Effect.map((result) => {
        const refs: TrackRef[] = [];

        for (const track of result.tracks?.items ?? []) {
          const ref = trackRef(track);

          if (ref !== null) refs.push(ref);
        }

        return refs;
      }),
    );

  /** The first album in a search page that carries a usable Spotify id. */
  const firstAlbum = (
    connection: ServiceConnection,
    text: string,
    limit: number,
  ): Effect.Effect<ReadonlyArray<AlbumRef>, ServiceError> =>
    getJson(
      connection.accessToken,
      catalogSearchPath("album", text, limit),
      AlbumSearch,
      { priority: "bulk" },
    ).pipe(
      Effect.map((result) => {
        const albums: AlbumRef[] = [];

        for (const album of result.albums?.items ?? []) {
          const ref = albumRef(album);

          if (ref !== null) albums.push(ref);
        }

        return albums;
      }),
    );

  const catalog: Catalog = {
    supportsIsrc: true,
    byIsrc: (connection, isrc) =>
      Effect.gen(function* () {
        const value = isrc.trim();

        if (value === "") return Option.none<TrackRef>();

        const found = yield* searchTracks(connection, `isrc:${value}`, 1);

        return Option.fromNullishOr(found[0]);
      }),
    search: (connection, query: CatalogQuery) => {
      const text = query.text.trim();

      if (text === "") return Stream.empty;

      // The shared CatalogQuery carries one free-text string (the matcher
      // sends "artist title"), so it cannot be split into Spotify's
      // `artist:`/`track:` fields without guessing where the artist ends.
      // Spotify's relevance on a plain query is the honest first pass.
      const limit = Math.min(
        Math.max(query.limit ?? searchLimitMax, 1),
        searchLimitMax,
      );

      return Stream.fromEffect(
        searchTracks(connection, text, limit),
      );
    },
    albumByUpc: (connection, upc) => {
      const value = upc.trim();

      if (value === "") return Effect.succeed(Option.none<AlbumRef>());

      return firstAlbum(connection, `upc:${value}`, 1).pipe(
        Effect.map((albums) => Option.fromNullishOr(albums[0])),
      );
    },
    albumSearch: (connection, query) => {
      const title = query.title.trim();
      const artist = query.artist.trim();

      if (title === "") return Effect.succeed(Option.none<AlbumRef>());

      // A field-filtered search is much narrower than free text; Spotify
      // still ranks loosely, so the exact title is required below.
      const text =
        artist === ""
          ? `album:${title}`
          : `album:${title} artist:${artist}`;

      return firstAlbum(connection, text, 5).pipe(
        Effect.map((albums) => {
          const wanted = normalise(title);
          const exact = albums.find(
            (album) => normalise(album.title) === wanted,
          );

          return Option.fromNullishOr(exact);
        }),
      );
    },
    artistImagesById: (connection, ids) => {
      const unique = [
        ...new Set(ids.map((id) => id.trim()).filter((id) => id !== "")),
      ];

      if (unique.length === 0) {
        return Effect.succeed(
          [] as ReadonlyArray<{ readonly id: string; readonly imageUrl: string | null }>,
        );
      }

      return Effect.forEach(
        batch(unique, artistsBatchLimit),
        (group) =>
          getJson(
            connection.accessToken,
            artistsPath(group),
            ArtistBatch,
            { priority: "bulk" },
          ).pipe(
            Effect.map((page) =>
              page.artists.flatMap(
                (
                  artist,
                ): ReadonlyArray<{
                  readonly id: string;
                  readonly imageUrl: string | null;
                }> => {
                  // Spotify keeps the requested order and answers `null` for
                  // an id it no longer knows; an id missing from the object is
                  // not echoed, so it is not reported either.
                  const id = artist?.id ?? null;

                  if (artist === null || id === null || id === "") return [];

                  return [{ id, imageUrl: imageUrl(artist.images) }];
                },
              ),
            ),
          ),
        { concurrency: 1 },
      ).pipe(Effect.map((pages) => pages.flat()));
    },
    artistSearch: (connection, name) => {
      const value = name.trim();

      if (value === "") return Effect.succeed(Option.none<ArtistRef>());

      return getJson(
        connection.accessToken,
        catalogSearchPath("artist", value, 5),
        ArtistSearch,
        { priority: "bulk" },
      ).pipe(
        Effect.map((result) => {
          const wanted = normalise(value);
          const match = (result.artists?.items ?? [])
            .map(artistRef)
            .find(
              (artist): artist is ArtistRef =>
                artist !== null && normalise(artist.name) === wanted,
            );

          return Option.fromNullishOr(match);
        }),
      );
    },
  };

  return defineMusicService({
    id: "spotify",
    auth,
    history: Option.some({ precision: "exact", fetchSince }),
    backfill: Option.none(),
    nowPlaying: Option.some({ nowPlaying }),
    top: Option.some({ scope: "full", top }),
    libraryRead: Option.some(libraryRead),
    libraryWrite: Option.some(libraryWrite),
    catalog: Option.some(catalog),
  });
};
