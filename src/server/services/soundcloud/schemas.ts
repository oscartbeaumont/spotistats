import { Schema } from "effect";

/**
 * The SoundCloud API shapes this service reads (T17).
 *
 * SoundCloud moved its public API to URN identifiers, and the current OpenAPI
 * document is the source these schemas follow:
 * https://developers.soundcloud.com/docs/api/explorer/api.json
 *
 * They are deliberately tolerant. SoundCloud omits optional fields on list
 * endpoints, returns `null` for an unset artwork, and can leave the uploader
 * out of an embedded object, so a missing identity or field is skipped by the
 * mapper rather than failing a whole page.
 */

const nullableString = Schema.optional(Schema.NullOr(Schema.String));

/** A user embedded in a track or playlist; only the fields used are kept. */
export const User = Schema.Struct({
  urn: nullableString,
  username: nullableString,
  full_name: nullableString,
  avatar_url: nullableString,
  permalink_url: nullableString,
});

export type User = typeof User.Type;

/** `GET /me`; the urn is the identity key, so it cannot be optional. */
export const Me = Schema.Struct({
  urn: Schema.String,
  username: nullableString,
  full_name: nullableString,
  avatar_url: nullableString,
  // Not in the current OpenAPI schema, but older `/me` responses carried it
  // and a missing value is simply `null` in the stored identity.
  email: nullableString,
  permalink_url: nullableString,
});

export type Me = typeof Me.Type;

/**
 * ISRCs used to live under `publisher_metadata.isrc`; the current Track
 * schema exposes a top-level `isrc`. Both are decoded so a response that
 * omits one but carries the other still reaches the matcher.
 */
export const PublisherMetadata = Schema.Struct({
  isrc: nullableString,
});

export type PublisherMetadata = typeof PublisherMetadata.Type;

export const Track = Schema.Struct({
  urn: nullableString,
  // A missing title is skipped by the mapper rather than failing the page;
  // the rest of the schema is equally tolerant.
  title: nullableString,
  /** The artist shown on SoundCloud when it differs from the uploader. */
  metadata_artist: nullableString,
  isrc: nullableString,
  publisher_metadata: Schema.optional(Schema.NullOr(PublisherMetadata)),
  duration: Schema.optional(Schema.NullOr(Schema.Finite)),
  artwork_url: nullableString,
  permalink_url: nullableString,
  /** Present on catalog results; a non-playable track cannot be written. */
  access: nullableString,
  user: Schema.optional(Schema.NullOr(User)),
  /** Set by the likes endpoints, which is when the track was saved. */
  liked_at: nullableString,
});

export type Track = typeof Track.Type;

/**
 * A playlist. SoundCloud models albums as playlists with
 * `playlist_type = "album"`; `ean` is the album's EAN/UPC when it has one.
 */
export const Playlist = Schema.Struct({
  urn: nullableString,
  title: nullableString,
  description: nullableString,
  sharing: nullableString,
  playlist_type: nullableString,
  set_type: nullableString,
  track_count: Schema.optional(Schema.NullOr(Schema.Finite)),
  artwork_url: nullableString,
  permalink_url: nullableString,
  ean: nullableString,
  user: Schema.optional(Schema.NullOr(User)),
  user_urn: nullableString,
  liked_at: nullableString,
});

export type Playlist = typeof Playlist.Type;

/**
 * The linked-partitioning envelope (ARCHITECTURE pagination: pass
 * `linked_partitioning=true` and follow `next_href` until it is absent).
 */
export const collection = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    collection: Schema.Array(item),
    next_href: nullableString,
  });

export type Collection<A> = {
  readonly collection: ReadonlyArray<A>;
  readonly next_href?: string | null;
};

export const Playlists = collection(Playlist);

export const Tracks = collection(Track);

export const Followings = collection(User);

/** What `POST https://secure.soundcloud.com/oauth/token` returns. */
export const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: nullableString,
  expires_in: Schema.optional(Schema.NullOr(Schema.Finite)),
  scope: nullableString,
  token_type: nullableString,
});

export type TokenResponse = typeof TokenResponse.Type;
