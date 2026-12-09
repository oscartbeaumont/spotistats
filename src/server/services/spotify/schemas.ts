import { Schema } from "effect";

/**
 * The Spotify Web API shapes this service reads (T12).
 *
 * These are the schemas the old browser client and the old server wrapper
 * carried, moved here so one module owns what Spotify returns. They are
 * deliberately tolerant: Spotify returns `null` where the docs say "nullable",
 * omits optional fields in list endpoints, and answers a playlist entry with a
 * podcast episode or a local file where a track was expected. Callers decode an
 * entry at a time where one unsupported item must not fail a whole page.
 */

/** One image in Spotify's descending-size list. */
export const Image = Schema.Struct({
  url: Schema.String,
  width: Schema.optional(Schema.NullOr(Schema.Finite)),
  height: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type Image = typeof Image.Type;

/** Spotify omits `external_urls` on some catalog objects. */
export const ExternalUrls = Schema.optional(
  Schema.NullOr(Schema.Struct({ spotify: Schema.String })),
);

export const Artist = Schema.Struct({
  // A deleted or merged artist can arrive without an id.
  id: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
  external_urls: ExternalUrls,
  uri: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Artist = typeof Artist.Type;

export const Album = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  artists: Schema.optional(Schema.Array(Artist)),
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
  external_urls: ExternalUrls,
  external_ids: Schema.optional(
    Schema.NullOr(Schema.Struct({ upc: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
  uri: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Album = typeof Album.Type;

export const Track = Schema.Struct({
  // Local files have no Spotify id; a play of one cannot be stored in the
  // normalised model and is skipped rather than given a made-up id.
  id: Schema.optional(Schema.NullOr(Schema.String)),
  // A playlist row can hold an episode; `type` is how that is told apart
  // before an episode is mistaken for a track with a missing duration.
  type: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  duration_ms: Schema.optional(Schema.NullOr(Schema.Finite)),
  uri: Schema.optional(Schema.NullOr(Schema.String)),
  is_local: Schema.optional(Schema.Boolean),
  external_urls: ExternalUrls,
  external_ids: Schema.optional(
    Schema.NullOr(Schema.Struct({ isrc: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
  album: Schema.optional(Schema.NullOr(Album)),
  artists: Schema.optional(Schema.Array(Artist)),
});

export type Track = typeof Track.Type;

/** What `GET /v1/me` returns; the fields the old server wrapper needed are kept. */
export const Profile = Schema.Struct({
  id: Schema.String,
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
  // Spotify returns `null` for an account with no email, so this cannot be a
  // plain optional string: `Schema.optional` only accepts absent or undefined.
  email: Schema.optional(Schema.NullOr(Schema.String)),
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
  uri: Schema.optional(Schema.NullOr(Schema.String)),
  external_urls: ExternalUrls,
  followers: Schema.optional(Schema.NullOr(Schema.Struct({ total: Schema.Finite }))),
});

export type Profile = typeof Profile.Type;

/** What `POST https://accounts.spotify.com/api/token` returns. */
export const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.optional(Schema.NullOr(Schema.String)),
  expires_in: Schema.optional(Schema.NullOr(Schema.Finite)),
  refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
  // Spotify sends the granted scopes on a code exchange and omits `scope` on
  // a refresh whose set did not change. T11 falls back to the scopes the flow
  // asked for when this is empty, so a missing field is not a reason to fail.
  scope: Schema.optional(Schema.NullOr(Schema.String)),
});

export type TokenResponse = typeof TokenResponse.Type;

/** The paging envelope shared by every offset-paged Spotify list. */
export interface Paged<A> {
  readonly items: ReadonlyArray<A>;
  readonly next?: string | null;
  readonly total?: number;
  readonly limit?: number;
  readonly offset?: number;
}

export const paged = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item),
    next: Schema.optional(Schema.NullOr(Schema.String)),
    total: Schema.optional(Schema.Finite),
    limit: Schema.optional(Schema.Finite),
    offset: Schema.optional(Schema.Finite),
  });

export const Playlist = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  public: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collaborative: Schema.optional(Schema.NullOr(Schema.Boolean)),
  owner: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.optional(Schema.NullOr(Schema.String)),
        display_name: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  // The February 2026 migration renamed this count from `tracks` to `items`;
  // both are accepted so a stale response and the current one both map.
  items: Schema.optional(
    Schema.NullOr(Schema.Struct({ total: Schema.optional(Schema.Finite) })),
  ),
  tracks: Schema.optional(Schema.NullOr(Schema.Struct({ total: Schema.optional(Schema.Finite) }))),
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
  external_urls: ExternalUrls,
  uri: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Playlist = typeof Playlist.Type;

export const Playlists = paged(Playlist);

/**
 * One row of `/me/playlists/{id}/items`.
 *
 * The entry keeps `item` and `track` as arbitrary JSON because Spotify moved
 * the track between the two names; decoding each entry against `Track` is what
 * keeps a podcast episode or an unavailable track from failing the page.
 */
export const PlaylistEntry = Schema.Struct({
  added_at: Schema.optional(Schema.NullOr(Schema.String)),
  added_by: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.optional(Schema.NullOr(Schema.String)) }))),
  is_local: Schema.optional(Schema.Boolean),
  item: Schema.optional(Schema.NullOr(Schema.Json)),
  track: Schema.optional(Schema.NullOr(Schema.Json)),
});

export type PlaylistEntry = typeof PlaylistEntry.Type;

export const PlaylistEntries = paged(PlaylistEntry);

/** A saved-track row from `GET /v1/me/tracks`. */
export const SavedTrackEntry = Schema.Struct({
  added_at: Schema.optional(Schema.NullOr(Schema.String)),
  is_local: Schema.optional(Schema.Boolean),
  track: Schema.optional(Schema.NullOr(Schema.Json)),
  item: Schema.optional(Schema.NullOr(Schema.Json)),
});

export type SavedTrackEntry = typeof SavedTrackEntry.Type;

export const SavedTrackEntries = paged(SavedTrackEntry);

/** A saved-album row; the album can be missing for an unavailable release. */
export const SavedAlbumEntry = Schema.Struct({
  added_at: Schema.optional(Schema.NullOr(Schema.String)),
  album: Schema.optional(Schema.NullOr(Album)),
});

export type SavedAlbumEntry = typeof SavedAlbumEntry.Type;

export const SavedAlbumEntries = paged(SavedAlbumEntry);

/** `GET /v1/me/following?type=artist` puts the page under `artists`. */
export const FollowedArtists = Schema.Struct({
  artists: Schema.Struct({
    items: Schema.Array(Artist),
    next: Schema.optional(Schema.NullOr(Schema.String)),
    cursors: Schema.optional(
      Schema.NullOr(Schema.Struct({ after: Schema.optional(Schema.NullOr(Schema.String)) })),
    ),
    total: Schema.optional(Schema.Finite),
  }),
});

export type FollowedArtists = typeof FollowedArtists.Type;

/** The currently-playing payload; a 204 answers `null` before decoding. */
export const CurrentlyPlaying = Schema.Struct({
  is_playing: Schema.optional(Schema.Boolean),
  currently_playing_type: Schema.optional(Schema.NullOr(Schema.String)),
  // Decoded per entry so a podcast episode does not fail the response.
  item: Schema.optional(Schema.NullOr(Schema.Json)),
  progress_ms: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type CurrentlyPlaying = typeof CurrentlyPlaying.Type;

export const RecentlyPlayed = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      played_at: Schema.String,
      context: Schema.optional(Schema.NullOr(Schema.Json)),
      track: Schema.optional(Schema.NullOr(Track)),
    }),
  ),
  next: Schema.optional(Schema.NullOr(Schema.String)),
  cursors: Schema.optional(Schema.NullOr(Schema.Json)),
});

export type RecentlyPlayed = typeof RecentlyPlayed.Type;

export const TopTracks = paged(Track);

export const TopArtists = paged(Artist);

/** Search returns the `tracks` page only when it was asked for tracks. */
export const TrackSearch = Schema.Struct({
  tracks: Schema.optional(Schema.NullOr(paged(Track))),
});

export type TrackSearch = typeof TrackSearch.Type;

/** A saved-albums transfer needs an album id; search answers in this shape. */
export const AlbumSearch = Schema.Struct({
  albums: Schema.optional(Schema.NullOr(paged(Album))),
});

export type AlbumSearch = typeof AlbumSearch.Type;

/** A followed-artists transfer needs an artist id; search answers in this shape. */
export const ArtistSearch = Schema.Struct({
  artists: Schema.optional(Schema.NullOr(paged(Artist))),
});

export type ArtistSearch = typeof ArtistSearch.Type;

/**
 * `GET /v1/artists?ids=` answers with one entry per requested id, in request
 * order, and `null` for an id Spotify no longer knows. The array is not
 * filtered, so a caller pairing it with its input must keep the positions.
 */
export const ArtistBatch = Schema.Struct({
  artists: Schema.Array(Schema.NullOr(Artist)),
});

export type ArtistBatch = typeof ArtistBatch.Type;
