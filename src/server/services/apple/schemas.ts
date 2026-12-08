import { Schema } from "effect";

/**
 * Apple Music API response shapes (ARCHITECTURE §6.3).
 *
 * Apple returns resource objects wrapped in `data` arrays with a `next` path.
 * Fields the app does not use are left out rather than modelled: this is not a
 * general Apple client, it is the smallest set of columns a play, a library
 * item or a catalog hit needs. Optional fields are optional because Apple
 * omits them from library resources, not because the schema is loose about
 * their type.
 */

export const Artwork = Schema.Struct({
  url: Schema.String,
  width: Schema.optional(Schema.NullOr(Schema.Finite)),
  height: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type Artwork = typeof Artwork.Type;

/**
 * Where a library resource points in the catalog.
 *
 * A library song's own id is `i.<hash>`; the catalog id is what a rating or a
 * catalog lookup needs, so it is preferred whenever Apple supplies it.
 */
export const PlayParams = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  catalogId: Schema.optional(Schema.NullOr(Schema.String)),
});

export type PlayParams = typeof PlayParams.Type;

export const SongAttributes = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)),
  artistName: Schema.String,
  albumName: Schema.optional(Schema.NullOr(Schema.String)),
  artwork: Schema.optional(Schema.NullOr(Artwork)),
  durationInMillis: Schema.optional(Schema.NullOr(Schema.Finite)),
  isrc: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  playParams: Schema.optional(Schema.NullOr(PlayParams)),
});

export type SongAttributes = typeof SongAttributes.Type;

export const Song = Schema.Struct({
  id: Schema.String,
  /** `songs` in the catalog, `library-songs` in a library response. */
  type: Schema.optional(Schema.String),
  attributes: SongAttributes,
});

export type Song = typeof Song.Type;

export const AlbumAttributes = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)),
  artistName: Schema.String,
  upc: Schema.optional(Schema.NullOr(Schema.String)),
  artwork: Schema.optional(Schema.NullOr(Artwork)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  playParams: Schema.optional(Schema.NullOr(PlayParams)),
  trackCount: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type AlbumAttributes = typeof AlbumAttributes.Type;

export const Album = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.String),
  attributes: AlbumAttributes,
});

export type Album = typeof Album.Type;

const PlaylistDescription = Schema.Struct({
  standard: Schema.optional(Schema.NullOr(Schema.String)),
});

const PlaylistTracks = Schema.Struct({
  data: Schema.Array(Song),
  meta: Schema.optional(Schema.NullOr(Schema.Struct({ total: Schema.Finite }))),
});

export const Playlist = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.String),
  attributes: Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(1)),
    description: Schema.optional(Schema.NullOr(PlaylistDescription)),
    artwork: Schema.optional(Schema.NullOr(Artwork)),
    canEdit: Schema.optional(Schema.NullOr(Schema.Boolean)),
    isPublic: Schema.optional(Schema.NullOr(Schema.Boolean)),
    url: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  relationships: Schema.optional(
    Schema.NullOr(Schema.Struct({ tracks: Schema.optional(PlaylistTracks) })),
  ),
});

export type Playlist = typeof Playlist.Type;

/** A personal rating. Only `1` (loved) and `-1` (disliked) are defined. */
export const Rating = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.String),
  attributes: Schema.Struct({ value: Schema.Finite }),
});

export type Rating = typeof Rating.Type;

const page = <A extends Schema.ConstraintDecoder<unknown>>(item: A) =>
  Schema.Struct({
    data: Schema.Array(item),
    /** A relative `/v1/...` path for a `GET`, or null on the last page. */
    next: Schema.optional(Schema.NullOr(Schema.String)),
  });

/**
 * Heavy rotation mixes albums, library albums, playlists and stations.
 *
 * Its envelope is decoded loosely so one station cannot fail the whole page;
 * the Apple service then keeps only the album-shaped items. Decoding the
 * envelope strictly as albums broke every user whose heavy rotation contained
 * a playlist or station.
 */
export const HeavyRotationItem = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.String),
  attributes: Schema.optional(Schema.Unknown),
});

export type HeavyRotationItem = typeof HeavyRotationItem.Type;

export const HeavyRotationPage = Schema.Struct({
  data: Schema.Array(HeavyRotationItem),
  next: Schema.optional(Schema.NullOr(Schema.String)),
});

export type HeavyRotationPage = typeof HeavyRotationPage.Type;

export const SongPage = page(Song);
export const AlbumPage = page(Album);
export const PlaylistPage = page(Playlist);
export const RatingPage = page(Rating);

export const Storefront = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.String),
});

export type Storefront = typeof Storefront.Type;

export const StorefrontPage = page(Storefront);

/** The Sign in with Apple token endpoint's response. */
export const AppleTokenResponse = Schema.Struct({
  access_token: Schema.optional(Schema.NullOr(Schema.String)),
  refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
  id_token: Schema.String,
  expires_in: Schema.optional(Schema.NullOr(Schema.Finite)),
  token_type: Schema.optional(Schema.NullOr(Schema.String)),
});

export type AppleTokenResponse = typeof AppleTokenResponse.Type;

/** One RSA key from Apple's `https://appleid.apple.com/auth/keys`. */
export const AppleJwk = Schema.Struct({
  kty: Schema.String,
  kid: Schema.String,
  use: Schema.optional(Schema.NullOr(Schema.String)),
  alg: Schema.optional(Schema.NullOr(Schema.String)),
  n: Schema.String,
  e: Schema.String,
});

export type AppleJwk = typeof AppleJwk.Type;

export const AppleJwks = Schema.Struct({
  keys: Schema.Array(AppleJwk),
});

export type AppleJwks = typeof AppleJwks.Type;

/** The claims of a Sign in with Apple `id_token` this build accepts. */
export const AppleIdTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  sub: Schema.String.check(Schema.isMinLength(1)),
  exp: Schema.Finite,
  iat: Schema.optional(Schema.NullOr(Schema.Finite)),
  email: Schema.optional(Schema.NullOr(Schema.String)),
  email_verified: Schema.optional(Schema.NullOr(Schema.Union([Schema.Boolean, Schema.String]))),
  is_private_email: Schema.optional(Schema.NullOr(Schema.Union([Schema.Boolean, Schema.String]))),
});

export type AppleIdTokenClaims = typeof AppleIdTokenClaims.Type;
