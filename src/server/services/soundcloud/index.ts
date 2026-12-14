import { Effect, Option, Stream } from "effect";
import type { Schema } from "effect";

import {
  isAuthorizationRejection,
  isClientCredentialFailure,
} from "~/lib/authorization";
import { normalise } from "~/lib/matching";

import type { Priority } from "../../limiter/bucket";
import {
  Upstream,
  type LimiterSource,
  type UpstreamOptions,
} from "../../limiter/client";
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
  LibraryReader,
  LibraryWriter,
  MusicService,
  NewPlaylist,
  OAuthProvider,
  OAuthTokens,
  ServiceConnection,
  ServiceIdentity,
} from "../MusicService";
import type {
  AlbumRef,
  ArtistRef,
  PlaylistRef,
  TrackRef,
} from "../model";
import {
  Followings,
  Me,
  Playlist,
  Playlists,
  TokenResponse,
  Tracks,
  type Collection,
  type Playlist as PlaylistShape,
  type Track,
  type User,
} from "./schemas";

/**
 * The SoundCloud API behind the shared music-service interface (T17).
 *
 * SoundCloud is a library-only service: it has no listening history, now
 * playing or native rankings, so this build exposes sign-in and a read/write
 * library of playlists, likes and follows. Albums are playlists whose
 * `playlist_type` is `album`; SoundCloud has no separate album resources.
 *
 * The API moved to URN identifiers (`soundcloud:tracks:123`) and OAuth 2.1
 * with mandatory PKCE. The endpoints and shapes below follow the current
 * OpenAPI document:
 * https://developers.soundcloud.com/docs/api/explorer/api.json
 *
 * Unlike the other providers, SoundCloud authenticates resource requests with
 * `Authorization: OAuth <token>`, not `Bearer`.
 */

const service = "soundcloud" as const;

const apiBase = "https://api.soundcloud.com";
const apiOrigin = new URL(apiBase).origin;
const authorizeEndpoint = "https://secure.soundcloud.com/authorize";
const tokenEndpoint = "https://secure.soundcloud.com/oauth/token";

/**
 * SoundCloud does not document granular scopes: its authorize endpoint takes
 * a blank `scope` and the token grants the application's full user access.
 * The empty sets keep the shared incremental-consent flow from asking for a
 * scope SoundCloud would reject.
 */
const scopes = { read: [], write: [] } as const;

/** SoundCloud returns 50 by default and accepts at most 200. */
const defaultPageSize = 50;
const maxPageSize = 200;

/**
 * How many tracks one playlist update carries.
 *
 * SoundCloud has no "add tracks" route: `PUT /playlists/{urn}` replaces the
 * whole ordered list. A large transfer therefore sends the list in
 * progressively larger chunks, so the last write is the complete playlist
 * while no single request is enormous. The consumer playlist limit is 500,
 * which remains the upstream's own ceiling.
 */
const playlistWriteChunk = 100;

/** The bindings and limiter the service needs to reach SoundCloud. */
export interface SoundCloudBindings extends LimiterSource {
  readonly SOUNDCLOUD_CLIENT_ID: string;
  readonly SOUNDCLOUD_CLIENT_SECRET: string;
}

export interface SoundCloudOptions {
  /** Injected in tests so a 429 retry does not spend wall time. */
  readonly upstream?: UpstreamOptions;
}

interface CallOptions {
  readonly priority: Priority;
  readonly scopes?: readonly string[];
}

const nonEmpty = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value.trim() === "" ? null : value;

/** Keeps the documented URN colons but escapes path separators. */
const pathSegment = (value: string): string =>
  value.replaceAll(/[/?#]/g, (char) => encodeURIComponent(char));

/** A granted scope string is space-separated and may be empty. */
const splitScopes = (scope: string | null | undefined): string[] =>
  (scope ?? "").split(" ").filter((item) => item !== "");

const imageOf = (playlist: PlaylistShape): string | null =>
  nonEmpty(playlist.artwork_url) ?? nonEmpty(playlist.user?.avatar_url);

/**
 * SoundCloud shows `metadata_artist` when the track's artist differs from the
 * uploader, and it can hold a comma-separated list. The uploader is the
 * fallback because every track has one.
 */
const artistNames = (track: Track): string[] => {
  const named = (track.metadata_artist ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");

  if (named.length > 0) return named;

  const uploader = nonEmpty(track.user?.username);

  return uploader === null ? [] : [uploader];
};

const trackRef = (track: Track): TrackRef | null => {
  const id = nonEmpty(track.urn);
  const title = nonEmpty(track.title);

  if (id === null || title === null) return null;

  // The uploader is the only user-shaped artist SoundCloud puts on a track.
  const uploader = track.user === undefined || track.user === null
    ? null
    : artistRef(track.user);

  return {
    service,
    id,
    // The current API puts the ISRC at the top level; older responses kept it
    // in publisher_metadata, and either is useful when it is present.
    isrc: nonEmpty(track.isrc) ?? nonEmpty(track.publisher_metadata?.isrc),
    title,
    artists: artistNames(track),
    artistRefs: uploader === null ? undefined : [uploader],
    // SoundCloud has no album on a track; the uploader's "release" field is
    // free text, not a linked album.
    album: null,
    durationMs: track.duration ?? null,
    imageUrl: nonEmpty(track.artwork_url) ?? nonEmpty(track.user?.avatar_url),
    url: nonEmpty(track.permalink_url),
  };
};

const playlistOwner = (playlist: PlaylistShape): string | null =>
  nonEmpty(playlist.user?.urn) ?? nonEmpty(playlist.user_urn);

const playlistRef = (
  playlist: PlaylistShape,
  externalUserId: string,
): PlaylistRef | null => {
  const id = nonEmpty(playlist.urn);
  const name = nonEmpty(playlist.title);

  if (id === null || name === null) return null;

  return {
    service,
    id,
    name,
    description: playlist.description ?? null,
    public:
      playlist.sharing === undefined || playlist.sharing === null
        ? null
        : playlist.sharing === "public",
    // SoundCloud playlists are not collaborative.
    collaborative: null,
    ownedByUser: playlistOwner(playlist) === externalUserId,
    trackCount: playlist.track_count ?? null,
    imageUrl: imageOf(playlist),
    url: nonEmpty(playlist.permalink_url),
  };
};

const albumRef = (playlist: PlaylistShape): AlbumRef | null => {
  const id = nonEmpty(playlist.urn);
  const title = nonEmpty(playlist.title);

  if (id === null || title === null) return null;

  const uploader = nonEmpty(playlist.user?.username);

  return {
    service,
    id,
    // SoundCloud calls it EAN; it is the same release identifier the matcher
    // looks for as a UPC.
    upc: nonEmpty(playlist.ean),
    title,
    artists: uploader === null ? [] : [uploader],
    imageUrl: imageOf(playlist),
    url: nonEmpty(playlist.permalink_url),
  };
};

const artistRef = (user: User): ArtistRef | null => {
  const id = nonEmpty(user.urn);

  if (id === null) return null;

  return {
    service,
    id,
    name: nonEmpty(user.username) ?? nonEmpty(user.full_name) ?? id,
    imageUrl: nonEmpty(user.avatar_url),
    url: nonEmpty(user.permalink_url),
  };
};

/**
 * Resolves a path against SoundCloud's API. An absolute link is only accepted
 * on SoundCloud's origin: every request carries the user's token, so a link
 * to another host is never followed.
 */
const apiUrl = (path: string): string =>
  path.startsWith("http://") || path.startsWith("https://")
    ? (nextPathFor(path, apiOrigin) ?? `${apiOrigin}/`)
    : `${apiBase}${path}`;

/** A collection URL with linked partitioning, the only paging SoundCloud keeps. */
const collectionUrl = (
  path: string,
  params: Readonly<Record<string, string>> = {},
): string => {
  const url = new URL(path, apiBase);

  url.searchParams.set("linked_partitioning", "true");
  url.searchParams.set("limit", String(maxPageSize));

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  return url.toString();
};

const authorizedRequest = (
  accessToken: string,
  path: string,
  init: {
    readonly method?: "GET" | "POST" | "PUT";
    readonly body?: unknown;
  } = {},
): Request => {
  const headers = new Headers({
    accept: "application/json; charset=utf-8",
    // SoundCloud's scheme is "OAuth", not "Bearer".
    authorization: `OAuth ${accessToken}`,
  });
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);

  if (body !== undefined) headers.set("content-type", "application/json");

  return new Request(apiUrl(path), {
    method: init.method ?? "GET",
    headers,
    body,
  });
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/** Splits items into the largest batches a single playlist write should carry. */
const batch = <A>(
  items: readonly A[],
  size: number,
): ReadonlyArray<ReadonlyArray<A>> => {
  const batches: A[][] = [];

  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }

  return batches;
};

/**
 * The tracks to append, preserving intentional repeats while staying
 * idempotent across a retry.
 *
 * A transfer step can fail after some chunks were written, and its retry sees
 * the playlist it already partly filled. Counting occurrences means a track
 * already present once is not added again, while a source playlist that holds
 * the same track twice still gets its second copy.
 */
const appendOnly = (
  existing: readonly string[],
  incoming: readonly string[],
): string[] => {
  const present = new Map<string, number>();

  for (const urn of existing) {
    present.set(urn, (present.get(urn) ?? 0) + 1);
  }

  const emitted = new Map<string, number>();
  const additions: string[] = [];

  for (const urn of incoming) {
    const occurrence = (emitted.get(urn) ?? 0) + 1;

    emitted.set(urn, occurrence);

    if (occurrence <= (present.get(urn) ?? 0)) continue;

    additions.push(urn);
  }

  return additions;
};

/**
 * Builds the SoundCloud service for one set of bindings.
 *
 * A factory rather than a module constant because the client id and secret are
 * Worker bindings and the limiter is a Durable Object the service addresses by
 * the binding it was given.
 */
export const createSoundCloudService = (
  bindings: SoundCloudBindings,
  options: SoundCloudOptions = {},
): MusicService => {
  const upstream = Upstream.make(
    { UPSTREAM_LIMITER: bindings.UPSTREAM_LIMITER },
    options.upstream,
  );

  /** Runs a call under the shared limiter; every request goes through it. */
  const withUpstream = <A, E>(effect: Effect.Effect<A, E, Upstream>) =>
    effect.pipe(Effect.provideService(Upstream, upstream));

  const getJson = <S extends Schema.ConstraintDecoder<unknown>>(
    accessToken: string,
    path: string,
    schema: S,
    call: CallOptions,
  ): Effect.Effect<S["Type"], ServiceError> =>
    withUpstream(
      serviceFetch(service, authorizedRequest(accessToken, path), {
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
        service,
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
        service,
        authorizedRequest(accessToken, path, { method, body }),
        {
          cost: 1,
          priority: call.priority,
          scopes: call.scopes ?? scopes.write,
        },
      ),
    ).pipe(Effect.asVoid);

  /**
   * A token-endpoint call. Only `invalid_grant` (or OpenID's `invalid_token`)
   * means the user's authorization is gone, so only that becomes
   * `ServiceUnauthorized`. `invalid_client` and `unauthorized_client` are the
   * application's own credentials being rejected, which a reconnect cannot
   * fix; they (and an unrecognised body) stay upstream failures so one bad
   * secret does not mark every connection for re-auth.
   */
  const tokenRequest = (
    body: URLSearchParams,
  ): Effect.Effect<OAuthTokens, ServiceError> =>
    withUpstream(
      serviceFetch(
        service,
        new Request(tokenEndpoint, {
          method: "POST",
          headers: {
            accept: "application/json; charset=utf-8",
            "content-type": "application/x-www-form-urlencoded",
          },
          body,
        }),
        {
          cost: 1,
          priority: "interactive",
          tokenEndpoint: true,
          schema: TokenResponse,
        },
      ),
    ).pipe(
      Effect.map(
        (token): OAuthTokens => ({
          accessToken: token.access_token,
          // SoundCloud rotates refresh tokens on every use; a response that
          // omits one leaves the caller with the token it already has.
          refreshToken: token.refresh_token ?? null,
          expiresInMs:
            token.expires_in === undefined || token.expires_in === null
              ? null
              : token.expires_in * 1000,
          scopes: splitScopes(token.scope),
        }),
      ),
      Effect.catchTags({
        ServiceUpstreamError: (error) =>
          (error.status === 400 || error.status === 401 || error.status === 403) &&
          !isClientCredentialFailure(error.message) &&
          isAuthorizationRejection(error.message)
            ? Effect.fail(
                new ServiceUnauthorized({
                  service,
                  message: error.message,
                }),
              )
            : Effect.fail(error),
        ServiceScopeMissing: (error) =>
          Effect.fail(
            new ServiceUnauthorized({
              service,
              message: `SoundCloud rejected the token request: ${error.scopes.join(", ")}`,
            }),
          ),
      }),
    );

  const auth: OAuthProvider = {
    // OAuth 2.1 and PKCE are both mandatory for SoundCloud user tokens.
    supportsPkce: true,
    // The empty sets are the point: see the comment on `scopes`. The write
    // upgrade still re-runs the flow so the token is fresh before a transfer.
    scopes,
    authorizeUrl: ({ state, redirectUri, codeChallenge, scopes: requested }) => {
      const url = new URL(authorizeEndpoint);

      url.searchParams.set("client_id", bindings.SOUNDCLOUD_CLIENT_ID);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("state", state);

      if (codeChallenge !== undefined) {
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }

      if (requested.length > 0) {
        url.searchParams.set("scope", requested.join(" "));
      }

      return url.toString();
    },
    exchangeCode: ({ code, redirectUri, codeVerifier }) => {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: bindings.SOUNDCLOUD_CLIENT_ID,
        client_secret: bindings.SOUNDCLOUD_CLIENT_SECRET,
        redirect_uri: redirectUri,
        code,
      });

      // The verifier is stored on the state row and only sent here; the
      // challenge travelled on the authorize URL.
      if (codeVerifier !== undefined) body.set("code_verifier", codeVerifier);

      return tokenRequest(body);
    },
    refresh: ({ refreshToken }) =>
      tokenRequest(
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: bindings.SOUNDCLOUD_CLIENT_ID,
          client_secret: bindings.SOUNDCLOUD_CLIENT_SECRET,
          refresh_token: refreshToken,
        }),
      ),
    identity: (accessToken) =>
      getJson(accessToken, "/me", Me, { priority: "interactive" }).pipe(
        Effect.map(
          (me): ServiceIdentity => ({
            externalUserId: me.urn,
            // A name is what the account shows first; the SoundCloud handle
            // is a fallback only. Setting the handle here left the new account
            // named after the username until the person edited Settings.
            displayName: nonEmpty(me.full_name) ?? nonEmpty(me.username),
            email: nonEmpty(me.email),
            // /me has no verification signal, so an address is unproven.
            emailVerified: false,
            avatarUrl: nonEmpty(me.avatar_url),
          }),
        ),
      ),
  };

  /** One linked-partitioning read, mapped page by page. */
  const pagedRead = <A, B>(
    connection: ServiceConnection,
    first: string,
    schema: Schema.ConstraintDecoder<Collection<A>>,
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

        for (const item of page.collection) {
          const mapped = map(item);

          if (mapped !== null) items.push(mapped);
        }

        // A linked-partitioning cursor is only followed on SoundCloud's own
        // origin; anything else ends the read rather than carrying the token
        // to another host.
        const next = nextPathFor(page.next_href, apiOrigin);

        return [
          [items],
          next === null || next === path
            ? Option.none()
            : Option.some(next),
        ] as const;
      }),
    );

  /**
   * The playlist's current track URNs, in order.
   *
   * SoundCloud replaces the whole list on every playlist write, so an append
   * starts from what is already there. In practice a transfer appends to a
   * playlist it just created, so this is the retry/resume path; if SoundCloud
   * ever hides a track the user cannot access, the replacement PUT cannot
   * carry it either and only that edge of an existing playlist is at risk.
   */
  const playlistTrackUrns = (
    connection: ServiceConnection,
    playlistId: string,
  ): Effect.Effect<ReadonlyArray<string>, ServiceError> =>
    pagedRead(
      connection,
      collectionUrl(
        `/playlists/${pathSegment(playlistId)}/tracks`,
      ),
      Tracks,
      (track) => nonEmpty(track.urn),
      { priority: "sync" },
    ).pipe(
      Stream.runCollect,
      Effect.map((pages) => pages.flatMap((page) => page)),
    );

  const libraryRead: LibraryReader = {
    playlists: (connection) =>
      pagedRead(
        connection,
        collectionUrl("/me/playlists", { show_tracks: "false" }),
        Playlists,
        (playlist) => playlistRef(playlist, connection.externalUserId),
        { priority: "sync" },
      ),
    playlistItems: (connection, playlistId) =>
      pagedRead(
        connection,
        collectionUrl(`/playlists/${pathSegment(playlistId)}/tracks`),
        Tracks,
        (track) => {
          const ref = trackRef(track);

          // SoundCloud does not report when a track was added to a playlist.
          return ref === null ? null : { track: ref, addedAt: null };
        },
        { priority: "sync" },
      ),
    likedTracks: (connection) =>
      pagedRead(
        connection,
        collectionUrl("/me/likes/tracks"),
        Tracks,
        (track) => {
          const ref = trackRef(track);

          return ref === null
            ? null
            : { track: ref, addedAt: track.liked_at ?? null };
        },
        { priority: "sync" },
      ),
    savedAlbums: (connection) =>
      pagedRead(
        connection,
        // Likes of playlists hold both real playlists and albums; the album
        // type is what separates a saved album from a followed playlist.
        collectionUrl("/me/likes/playlists"),
        Playlists,
        (playlist) =>
          playlist.playlist_type === "album" ? albumRef(playlist) : null,
        { priority: "sync" },
      ),
    followedArtists: (connection) =>
      pagedRead(
        connection,
        collectionUrl("/me/followings"),
        Followings,
        artistRef,
        { priority: "sync" },
      ),
  };

  const libraryWrite: LibraryWriter = {
    createPlaylist: (connection, playlist: NewPlaylist) =>
      postJson(
        connection.accessToken,
        "/playlists",
        {
          playlist: {
            title: playlist.name,
            description: playlist.description,
            // JSON.stringify omits an undefined description, which is the
            // documented way to leave it unset.
            sharing: playlist.public === true ? "public" : "private",
            set_type: "playlist",
          },
        },
        Playlist,
        { priority: "bulk" },
      ).pipe(
        Effect.flatMap((created) => {
          const ref = playlistRef(created, connection.externalUserId);

          return ref === null
            ? Effect.fail(
                new ServiceUpstreamError({
                  service,
                  status: null,
                  message:
                    "SoundCloud created a playlist without a urn; it cannot be written to.",
                }),
              )
            : Effect.succeed({
                ...ref,
                // The request created it for this user, whether or not the
                // response included the owner.
                ownedByUser: true,
                trackCount: ref.trackCount ?? 0,
              });
        }),
      ),
    addToPlaylist: (connection, playlistId, tracks) =>
      Effect.gen(function* () {
        const incoming = tracks.flatMap((track) =>
          track.service === service && track.id !== "" ? [track.id] : [],
        );

        if (incoming.length === 0) return;

        const existing = yield* playlistTrackUrns(connection, playlistId);
        const additions = appendOnly(existing, incoming);

        if (additions.length === 0) return;

        const written = [...existing];

        for (const group of batch(additions, playlistWriteChunk)) {
          written.push(...group);

          yield* send(
            connection.accessToken,
            "PUT",
            `/playlists/${pathSegment(playlistId)}`,
            // SoundCloud replaces the ordered list, so every chunk sends all
            // tracks written so far rather than only the new ones.
            { playlist: { tracks: written.map((urn) => ({ urn })) } },
            { priority: "bulk" },
          );
        }
      }),
    likeTracks: (connection, tracks) =>
      Effect.forEach(
        tracks,
        (track) =>
          track.service === service && track.id !== ""
            ? send(
                connection.accessToken,
                "POST",
                `/likes/tracks/${pathSegment(track.id)}`,
                undefined,
                { priority: "bulk" },
              )
            : Effect.void,
        { concurrency: 1, discard: true },
      ),
    saveAlbums: (connection, albums) =>
      Effect.forEach(
        albums,
        (album) =>
          album.service === service && album.id !== ""
            ? send(
                connection.accessToken,
                "POST",
                `/likes/playlists/${pathSegment(album.id)}`,
                undefined,
                { priority: "bulk" },
              )
            : Effect.void,
        { concurrency: 1, discard: true },
      ),
    followArtists: (connection, artists) =>
      Effect.forEach(
        artists,
        (artist) =>
          artist.service === service && artist.id !== ""
            ? send(
                connection.accessToken,
                "PUT",
                `/me/followings/${pathSegment(artist.id)}`,
                undefined,
                { priority: "bulk" },
              )
            : Effect.void,
        { concurrency: 1, discard: true },
      ),
  };

  const catalog: Catalog = {
    /*
     * SoundCloud's catalog rarely carries an ISRC and its search has no ISRC
     * field, so the shared matcher must not spend a lookup on one. When a
     * search result does carry an ISRC it is kept on the TrackRef.
     */
    supportsIsrc: false,
    byIsrc: () => Effect.succeedNone,
    search: (connection, query: CatalogQuery) => {
      const text = query.text.trim();

      if (text === "") return Stream.empty;

      const limit = clamp(query.limit ?? defaultPageSize, 1, maxPageSize);
      const url = new URL(`${apiBase}/tracks`);

      url.searchParams.set("q", text);
      // The guide's search example asks for playable tracks; a blocked track
      // cannot be transferred or liked, so it is not a useful match.
      url.searchParams.set("access", "playable");
      url.searchParams.set("linked_partitioning", "true");
      url.searchParams.set("limit", String(limit));

      /*
       * One page only. The shared matcher takes `searchLimit` pages, not
       * tracks, so following `next_href` here would spend ten search calls
       * and collect far more candidates than it will ever score. Spotify's
       * search behaves the same way: relevance on the first page is the
       * honest pass, and a second lookup is the caller's decision.
       */
      return Stream.fromEffect(
        getJson(connection.accessToken, url.toString(), Tracks, {
          priority: "interactive",
        }).pipe(
          Effect.map((page) =>
            page.collection.flatMap((track) => {
              const access = nonEmpty(track.access);

              if (access !== null && access !== "playable") return [];

              const ref = trackRef(track);

              return ref === null ? [] : [ref];
            }),
          ),
        ),
      );
    },
    albumSearch: (connection, query) => {
      const title = query.title.trim();

      if (title === "") return Effect.succeed(Option.none<AlbumRef>());

      const url = new URL(`${apiBase}/playlists`);

      url.searchParams.set("q", `${query.artist} ${title}`.trim());
      url.searchParams.set("limit", "10");
      url.searchParams.set("linked_partitioning", "true");

      return getJson(connection.accessToken, url.toString(), Playlists, {
        priority: "bulk",
      }).pipe(
        Effect.map((page) => {
          const wanted = normalise(title);
          const found = page.collection
            .filter(
              (playlist) =>
                playlist.playlist_type === "album" &&
                normalise(nonEmpty(playlist.title) ?? "") === wanted,
            )
            .map(albumRef)
            .find((album): album is AlbumRef => album !== null);

          return Option.fromNullishOr(found);
        }),
      );
    },
    artistSearch: (connection, name) => {
      const text = name.trim();

      if (text === "") return Effect.succeed(Option.none<ArtistRef>());

      const url = new URL(`${apiBase}/users`);

      url.searchParams.set("q", text);
      url.searchParams.set("limit", "10");
      url.searchParams.set("linked_partitioning", "true");

      return getJson(connection.accessToken, url.toString(), Followings, {
        priority: "bulk",
      }).pipe(
        Effect.map((page) => {
          const wanted = normalise(text);
          const found = page.collection
            .map(artistRef)
            .find(
              (artist): artist is ArtistRef =>
                artist !== null && normalise(artist.name) === wanted,
            );

          return Option.fromNullishOr(found);
        }),
      );
    },
  };

  return defineMusicService({
    id: service,
    auth,
    // SoundCloud has no history, now playing or native rankings.
    history: Option.none(),
    backfill: Option.none(),
    nowPlaying: Option.none(),
    top: Option.none(),
    libraryRead: Option.some(libraryRead),
    libraryWrite: Option.some(libraryWrite),
    catalog: Option.some(catalog),
  });
};
