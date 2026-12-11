import type { Effect, Option, Stream } from "effect";

import type { Capabilities, ServiceId } from "~/api";

import type { ServiceError } from "./errors";
import type {
  AlbumRef,
  ArtistRef,
  HistoryPlay,
  LibraryTrack,
  NowPlaying,
  PlaylistRef,
  PlayPrecision,
  TrackRef,
} from "./model";

/**
 * The one interface every music service implements (ARCHITECTURE §6.3).
 *
 * Optional parts are `Option`s rather than absent methods so "this service has
 * no library" is part of the type: a workflow that offers saving albums has to
 * look at `capabilities`, and the compiler still refuses a call to a part the
 * service cannot provide. Reads return `Stream`s of pages so a large library
 * never has to fit in memory.
 */

/** One page of a streamed read. */
export type Page<A> = ReadonlyArray<A>;

/**
 * A linked account, with the access token the caller already refreshed.
 *
 * The token is passed in rather than looked up so service implementations do
 * not each depend on the token store, and so a caller can reuse one refreshed
 * token across a whole sync pass.
 */
export interface ServiceConnection {
  readonly identityId: string;
  readonly externalUserId: string;
  readonly accessToken: string;
  /** Space-separated scopes are split when the identity is loaded. */
  readonly scopes: readonly string[];
}

/** What a provider says about the signed-in user, before Spotistats stores it. */
export interface ServiceIdentity {
  /** Spotify id, Apple `sub`, Google `sub`, Last.fm username, SoundCloud urn. */
  readonly externalUserId: string;
  readonly displayName: string | null;
  readonly email: string | null;
  /**
   * True only when the provider itself vouched for the email. A provider with
   * no verification signal omits it, which means the same as false.
   */
  readonly emailVerified?: boolean;
  readonly avatarUrl: string | null;
}

/** Tokens a provider returns from a code exchange or a refresh. */
export interface OAuthTokens {
  readonly accessToken: string;
  /** The rotated refresh token, or `null` when the provider did not issue one. */
  readonly refreshToken: string | null;
  /** Lifetime from now; `null` for a token with no expiry. */
  readonly expiresInMs: number | null;
  readonly scopes: readonly string[];
}

export interface AuthorizeRequest {
  readonly state: string;
  readonly redirectUri: string;
  readonly scopes: readonly string[];
  /**
   * The PKCE S256 challenge for the authorize URL, when the provider supports
   * PKCE. The verifier itself never leaves the Worker until the code exchange.
   */
  readonly codeChallenge?: string;
  /** Some providers only show the consent screen when explicitly asked. */
  readonly forceConsent?: boolean;
}

export interface ExchangeCodeRequest {
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier?: string;
}

export interface RefreshTokenRequest {
  readonly refreshToken: string;
  /** Some providers scope a refresh to the user it belongs to. */
  readonly externalUserId: string;
}

/** How a service signs a user in, and keeps that sign-in alive. */
export interface OAuthProvider {
  readonly supportsPkce: boolean;
  /** The scopes read-only sign-in and sync request. */
  readonly scopes: {
    readonly read: readonly string[];
    readonly write: readonly string[];
  };
  readonly authorizeUrl: (request: AuthorizeRequest) => string;
  readonly exchangeCode: (
    request: ExchangeCodeRequest,
  ) => Effect.Effect<OAuthTokens, ServiceError>;
  readonly refresh: (
    request: RefreshTokenRequest,
  ) => Effect.Effect<OAuthTokens, ServiceError>;
  readonly identity: (
    accessToken: string,
  ) => Effect.Effect<ServiceIdentity, ServiceError>;
}

/** One page of history, and where the next page starts. */
export interface HistoryPage {
  readonly plays: readonly HistoryPlay[];
  /** `null` when the service has no more plays after this page. */
  readonly nextCursor: string | null;
}

/** Incremental history: only plays after `cursor` (or the recent window). */
export interface HistorySource {
  /** Whether the timestamps are the service's own or an estimate. */
  readonly precision: PlayPrecision;
  readonly fetchSince: (
    connection: ServiceConnection,
    cursor: string | null,
  ) => Stream.Stream<HistoryPage, ServiceError>;
}

/** Full history, oldest page first (Last.fm's scrobble backfill). */
export interface HistoryBackfill {
  readonly backfill: (
    connection: ServiceConnection,
    cursor: string | null,
  ) => Stream.Stream<HistoryPage, ServiceError>;
}

/** The current track, where the service exposes one. */
export interface NowPlayingSource {
  readonly nowPlaying: (
    connection: ServiceConnection,
  ) => Effect.Effect<Option.Option<NowPlaying>, ServiceError>;
}

/** The ranges every service's native ranking can be asked for. */
export const topRanges = ["4weeks", "6months", "alltime"] as const;

export type TopRange = (typeof topRanges)[number];

export type TopKind = "tracks" | "artists" | "albums";

export interface TopQuery {
  readonly kind: TopKind;
  readonly range: TopRange;
  readonly limit: number;
  readonly offset?: number;
}

/** A ranked item; the tag says which ref the page carries. */
export type TopItem =
  | { readonly kind: "track"; readonly track: TrackRef }
  | { readonly kind: "artist"; readonly artist: ArtistRef }
  | { readonly kind: "album"; readonly album: AlbumRef };

export interface TopPage {
  readonly items: readonly TopItem[];
  /** `null` when the ranking is exhausted. */
  readonly nextOffset: number | null;
}

/** The service's own rankings, which cover listening that predates Spotistats. */
export interface TopSource {
  /** Apple only exposes heavy rotation, not a full set of ranges. */
  readonly scope: "full" | "partial";
  readonly top: (
    connection: ServiceConnection,
    query: TopQuery,
  ) => Stream.Stream<TopPage, ServiceError>;
}

/** Reading a library. Every category the service offers streams pages. */
/** The size of each library list; null means the service cannot tell cheaply. */
export interface LibraryCounts {
  readonly likedTracks: number | null;
  readonly savedAlbums: number | null;
  readonly followedArtists: number | null;
}

export interface LibraryReader {
  readonly playlists: (
    connection: ServiceConnection,
  ) => Stream.Stream<Page<PlaylistRef>, ServiceError>;
  readonly playlistItems: (
    connection: ServiceConnection,
    playlistId: string,
  ) => Stream.Stream<Page<LibraryTrack>, ServiceError>;
  readonly likedTracks: (
    connection: ServiceConnection,
  ) => Stream.Stream<Page<LibraryTrack>, ServiceError>;
  readonly savedAlbums: (
    connection: ServiceConnection,
  ) => Stream.Stream<Page<AlbumRef>, ServiceError>;
  readonly followedArtists: (
    connection: ServiceConnection,
  ) => Stream.Stream<Page<ArtistRef>, ServiceError>;
  /**
   * How large each list is. A service that can answer from one page's `total`
   * implements this so opening a transfer does not page a whole library just
   * to show a count.
   */
  readonly counts?: (
    connection: ServiceConnection,
  ) => Effect.Effect<LibraryCounts, ServiceError>;
}

export interface NewPlaylist {
  readonly name: string;
  readonly description?: string;
  readonly public?: boolean;
}

/**
 * Writing a library. Callers pass a batch and the service splits it to fit its
 * own limit, so a transfer does not need to know 100 versus 1 per request;
 * `capabilities.writeBatch` tells the UI which shape it is.
 */
export interface LibraryWriter {
  readonly createPlaylist: (
    connection: ServiceConnection,
    playlist: NewPlaylist,
  ) => Effect.Effect<PlaylistRef, ServiceError>;
  readonly addToPlaylist: (
    connection: ServiceConnection,
    playlistId: string,
    tracks: readonly TrackRef[],
  ) => Effect.Effect<void, ServiceError>;
  readonly likeTracks: (
    connection: ServiceConnection,
    tracks: readonly TrackRef[],
  ) => Effect.Effect<void, ServiceError>;
  readonly saveAlbums: (
    connection: ServiceConnection,
    albums: readonly AlbumRef[],
  ) => Effect.Effect<void, ServiceError>;
  readonly followArtists: (
    connection: ServiceConnection,
    artists: readonly ArtistRef[],
  ) => Effect.Effect<void, ServiceError>;
}

export interface CatalogQuery {
  /** Free text: an artist and title, or just a title for the second pass. */
  readonly text: string;
  readonly limit?: number;
}

/** Looking tracks up in the service's catalog, for matching a transfer. */
export interface Catalog {
  /** Whether ISRC lookups are meaningful; SoundCloud rarely has them. */
  readonly supportsIsrc: boolean;
  readonly byIsrc: (
    connection: ServiceConnection,
    isrc: string,
  ) => Effect.Effect<Option.Option<TrackRef>, ServiceError>;
  readonly search: (
    connection: ServiceConnection,
    query: CatalogQuery,
  ) => Stream.Stream<Page<TrackRef>, ServiceError>;

  /**
   * Album lookup for a saved-albums transfer.
   *
   * Albums are not tracks, so the track matcher cannot help: a transfer needs
   * the target's own album id before `saveAlbums` can write it. Both methods
   * are optional because a service without album search (Last.fm, YouTube)
   * genuinely cannot receive saved albums; the transfer rejects that category
   * instead of writing the source's ids into the target.
   */
  readonly albumByUpc?: (
    connection: ServiceConnection,
    upc: string,
  ) => Effect.Effect<Option.Option<AlbumRef>, ServiceError>;
  readonly albumSearch?: (
    connection: ServiceConnection,
    query: { readonly title: string; readonly artist: string },
  ) => Effect.Effect<Option.Option<AlbumRef>, ServiceError>;

  /**
   * Artist lookup for a followed-artists transfer, by display name.
   *
   * Like albums, a followed artist must be written with the target's own id;
   * `followArtists` cannot accept another service's id.
   */
  readonly artistSearch?: (
    connection: ServiceConnection,
    name: string,
  ) => Effect.Effect<Option.Option<ArtistRef>, ServiceError>;

  /**
   * Portraits for a batch of artist ids, for a page whose history rows only
   * carry display names. The result is keyed by the provider's own id, and an
   * artist the provider no longer returns is simply absent; a missing image
   * is reported as `null` rather than dropped so the caller can cache the
   * answer.
   */
  readonly artistImagesById?: (
    connection: ServiceConnection,
    ids: readonly string[],
  ) => Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly imageUrl: string | null }>,
    ServiceError
  >;
}

/**
 * A service with every part optional except sign-in.
 *
 * `capabilities` is derived by `defineMusicService` from the parts that are
 * actually present, so a service cannot advertise a library it does not read.
 */
export interface MusicService {
  readonly id: ServiceId;
  readonly capabilities: Capabilities;
  readonly auth: OAuthProvider;
  readonly history: Option.Option<HistorySource>;
  readonly backfill: Option.Option<HistoryBackfill>;
  readonly nowPlaying: Option.Option<NowPlayingSource>;
  readonly top: Option.Option<TopSource>;
  readonly libraryRead: Option.Option<LibraryReader>;
  readonly libraryWrite: Option.Option<LibraryWriter>;
  readonly catalog: Option.Option<Catalog>;
}

/** A service before its capabilities have been derived. */
export type MusicServiceParts = Omit<MusicService, "capabilities">;
