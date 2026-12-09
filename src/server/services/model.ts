import { Schema } from "effect";

import { ServiceId } from "~/api/services";

/**
 * The shared music-service model (ARCHITECTURE §6.1).
 *
 * These are Effect Schemas rather than plain interfaces so a file import, an
 * archive and an upstream response all decode through the same definitions
 * that the client sees. The `ServiceId` schema lives in the HTTP contract
 * (`~/api`) and is re-exported here: the flag table and the model must agree
 * on what a service is, and one list cannot drift from the other.
 */

export { ServiceId } from "~/api/services";

/** Every service, in the order the contract lists them. */
export const serviceIds = ServiceId.literals;

/**
 * Where a play came from. Services report their own history; the `file:`
 * variants are uploaded exports, which are the only exact history Apple and
 * YouTube provide (ARCHITECTURE §7.4). A file play is a different source from
 * the API play of the same service, so the two may dedupe against each other.
 */
export const playSources = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
  "file:spotify-extended",
  "file:apple-activity",
  "file:youtube-takeout",
  "file:archive",
  "file:csv",
] as const;

export type PlaySource = (typeof playSources)[number];

export const PlaySource = Schema.Literals(playSources);

/** Whether a play's timestamp is the source's own or an estimate. */
export const PlayPrecision = Schema.Literals(["exact", "approx"]);

export type PlayPrecision = typeof PlayPrecision.Type;

/** An artist as one service identifies it. */
export const ArtistRef = Schema.Struct({
  service: ServiceId,
  id: Schema.String,
  name: Schema.String,
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * MusicBrainz's artist id, when a source supplies it. No service in this
   * build reports one yet; the field is here so a future cross-reference can
   * fill it without another migration.
   */
  musicbrainzId: Schema.optional(Schema.NullOr(Schema.String)),
});

export type ArtistRef = typeof ArtistRef.Type;

/** A track as one service identifies it. */
export const TrackRef = Schema.Struct({
  service: ServiceId,
  id: Schema.String,
  /** Present when the source or its catalog supplies one; the matcher's key. */
  isrc: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  /** Display names, primary artist first. */
  artists: Schema.Array(Schema.String),
  /**
   * The same artists as service refs, when the provider reports ids. Providers
   * without artist ids (Apple, Last.fm, file imports) leave it undefined.
   */
  artistRefs: Schema.optional(Schema.Array(ArtistRef)),
  album: Schema.optional(Schema.NullOr(Schema.String)),
  durationMs: Schema.optional(Schema.NullOr(Schema.Finite)),
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

export type TrackRef = typeof TrackRef.Type;

/** An album as one service identifies it. */
export const AlbumRef = Schema.Struct({
  service: ServiceId,
  id: Schema.String,
  /** Universal Product Code, where the service exposes it for matching. */
  upc: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  artists: Schema.Array(Schema.String),
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

export type AlbumRef = typeof AlbumRef.Type;

/** A playlist as one service identifies it. */
export const PlaylistRef = Schema.Struct({
  service: ServiceId,
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  public: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collaborative: Schema.optional(Schema.NullOr(Schema.Boolean)),
  /**
   * Whether the signed-in user owns it. Transfers may only write into their
   * own playlists; followed playlists are read-only for them.
   */
  ownedByUser: Schema.Boolean,
  trackCount: Schema.optional(Schema.NullOr(Schema.Finite)),
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

export type PlaylistRef = typeof PlaylistRef.Type;

/** One listen as a service (or an uploaded export) reports it. */
export const HistoryPlay = Schema.Struct({
  track: TrackRef,
  /** The source's own timestamp; see the UserStore's start-time normalisation. */
  playedAtMs: Schema.Finite,
  msPlayed: Schema.optional(Schema.NullOr(Schema.Finite)),
  precision: PlayPrecision,
  /** Stable per-source id, or a hash the caller derives from the fields. */
  sourcePlayId: Schema.String,
});

export type HistoryPlay = typeof HistoryPlay.Type;

/** A track saved in a library, with when the user added it where known. */
export const LibraryTrack = Schema.Struct({
  track: TrackRef,
  /** ISO timestamp of when it was saved; ordering matters when restoring. */
  addedAt: Schema.NullOr(Schema.String),
});

export type LibraryTrack = typeof LibraryTrack.Type;

/** What a service says is playing right now. */
export const NowPlaying = Schema.Struct({
  track: TrackRef,
  /** Position in the track, when the service reports it. */
  progressMs: Schema.optional(Schema.NullOr(Schema.Finite)),
  isPlaying: Schema.Boolean,
});

export type NowPlaying = typeof NowPlaying.Type;

/** Narrows an arbitrary string to a known service. */
export const isServiceId = (value: string | null): value is ServiceId =>
  value !== null && (serviceIds as readonly string[]).includes(value);
