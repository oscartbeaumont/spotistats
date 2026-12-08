import { Schema } from "effect";

import { normalise } from "~/lib/matching";

import type {
  AlbumRef,
  ArtistRef,
  HistoryPlay,
  LibraryTrack,
  TrackRef,
} from "../model";

/**
 * The Last.fm JSON shapes this build reads, and the mapping to our model.
 *
 * Last.fm's payloads are XML-derived JSON: text fields are `{ "#text": … }`,
 * numbers are strings, and a single item arrives as an object where several
 * arrive as an array. The schemas below pin the shape, `ArrayEnsure` absorbs
 * the one-or-many difference, and the small mappers at the bottom turn a
 * payload into the shared model so the mapping is testable without HTTP.
 */

/** One `image` entry; sizes are small, medium, large, extralarge and mega. */
const Image = Schema.Struct({
  "#text": Schema.String,
  size: Schema.String,
});

const Images = Schema.Array(Image);

/** The `{ "#text": … }` artist on recent and loved tracks. */
const TextArtist = Schema.Struct({
  "#text": Schema.String,
  mbid: Schema.optional(Schema.String),
});

/** The `{ name: … }` artist on top lists, which uses a different shape. */
const NamedArtist = Schema.Struct({
  name: Schema.String,
  mbid: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
});

const AlbumText = Schema.Struct({
  "#text": Schema.String,
  mbid: Schema.optional(Schema.String),
});

/** The page counts every list response carries under `"@attr"`. */
export const PageAttr = Schema.Struct({
  page: Schema.optional(Schema.String),
  perPage: Schema.optional(Schema.String),
  totalPages: Schema.String,
  total: Schema.String,
});

/**
 * One scrobble or loved track.
 *
 * `date` is absent on the now-playing entry, which is how that entry is told
 * apart from a real scrobble even before `"@attr".nowplaying` is read.
 */
export const RecentTrack = Schema.Struct({
  artist: TextArtist,
  name: Schema.String,
  mbid: Schema.optional(Schema.String),
  album: Schema.optional(AlbumText),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Images),
  date: Schema.optional(
    Schema.Struct({
      uts: Schema.String,
      "#text": Schema.optional(Schema.String),
    }),
  ),
  "@attr": Schema.optional(
    Schema.Struct({ nowplaying: Schema.optional(Schema.String) }),
  ),
  duration: Schema.optional(Schema.String),
  loved: Schema.optional(Schema.String),
});

export type RecentTrack = typeof RecentTrack.Type;

export const RecentTracksResponse = Schema.Struct({
  recenttracks: Schema.Struct({
    track: Schema.optional(Schema.ArrayEnsure(RecentTrack)),
    "@attr": PageAttr,
  }),
});

export const LovedTracksResponse = Schema.Struct({
  lovedtracks: Schema.Struct({
    track: Schema.optional(Schema.ArrayEnsure(RecentTrack)),
    "@attr": PageAttr,
  }),
});

export const SessionResponse = Schema.Struct({
  session: Schema.Struct({
    name: Schema.String,
    key: Schema.String,
    subscriber: Schema.optional(Schema.String),
    playcount: Schema.optional(Schema.String),
  }),
});

export const UserInfoResponse = Schema.Struct({
  user: Schema.Struct({
    name: Schema.String,
    realname: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    image: Schema.optional(Images),
  }),
});

const TopTrack = Schema.Struct({
  artist: NamedArtist,
  name: Schema.String,
  mbid: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Images),
  duration: Schema.optional(Schema.String),
  playcount: Schema.optional(Schema.String),
});

const TopAlbum = Schema.Struct({
  artist: NamedArtist,
  name: Schema.String,
  mbid: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Images),
  playcount: Schema.optional(Schema.String),
});

const TopArtist = Schema.Struct({
  name: Schema.String,
  mbid: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Images),
  playcount: Schema.optional(Schema.String),
});

export const TopTracksResponse = Schema.Struct({
  toptracks: Schema.Struct({
    track: Schema.optional(Schema.ArrayEnsure(TopTrack)),
    "@attr": PageAttr,
  }),
});

export const TopAlbumsResponse = Schema.Struct({
  topalbums: Schema.Struct({
    album: Schema.optional(Schema.ArrayEnsure(TopAlbum)),
    "@attr": PageAttr,
  }),
});

export const TopArtistsResponse = Schema.Struct({
  topartists: Schema.Struct({
    artist: Schema.optional(Schema.ArrayEnsure(TopArtist)),
    "@attr": PageAttr,
  }),
});

export const LoveResponse = Schema.Struct({
  status: Schema.optional(Schema.String),
});

/** Every Last.fm failure carries a numeric code and a message. */
export const ErrorResponse = Schema.Struct({
  error: Schema.Union([Schema.Finite, Schema.String]),
  message: Schema.optional(Schema.String),
});

export type ErrorResponse = typeof ErrorResponse.Type;

/** The largest image URL a payload offers, preferring the highest resolution. */
const imageUrl = (
  images: readonly (typeof Image.Type)[] | undefined,
): string | null => {
  const sizes = ["mega", "extralarge", "large", "medium", "small"];

  for (const size of sizes) {
    const match = images?.find(
      (image) => image.size === size && image["#text"] !== "",
    );

    if (match) return match["#text"];
  }

  return images?.find((image) => image["#text"] !== "")?.["#text"] ?? null;
};

/**
 * A Last.fm track id: its MusicBrainz id when it has one, otherwise the same
 * normalised artist-and-title key the UserStore uses.
 *
 * Empty MBIDs are common (uploads and local files), so an empty string must
 * not become a shared id that merges unrelated tracks.
 */
export const trackId = (
  artist: string,
  title: string,
  mbid: string | undefined,
): string => {
  const musicBrainz = mbid?.trim() ?? "";

  return musicBrainz !== ""
    ? musicBrainz
    : `norm:${normalise(artist)}|${normalise(title)}`;
};

/** The shared `TrackRef` for a recent or loved track. */
export const trackRef = (track: RecentTrack): TrackRef => {
  const artist = track.artist["#text"];
  const duration = Number(track.duration);

  return {
    service: "lastfm",
    id: trackId(artist, track.name, track.mbid),
    title: track.name,
    artists: [artist],
    album:
      track.album && track.album["#text"] !== ""
        ? track.album["#text"]
        : null,
    durationMs:
      Number.isFinite(duration) && duration > 0
        ? Math.round(duration * 1000)
        : null,
    imageUrl: imageUrl(track.image),
    url: track.url ?? null,
  };
};

/**
 * One scrobble as a `HistoryPlay`.
 *
 * `sourcePlayId` pairs the scrobble time with the track id, so re-reading a
 * page (a retried workflow step, an overlapping sync) upserts instead of
 * duplicating. The timestamp is when playback started, which is what last.fm
 * scrobbles record and what the UserStore dedupes on.
 */
export const historyPlay = (track: RecentTrack): HistoryPlay | null => {
  const uts = Number(track.date?.uts);

  if (!Number.isFinite(uts) || uts <= 0) return null;

  const ref = trackRef(track);

  if (ref.title.trim() === "" || ref.artists[0]?.trim() === "") return null;

  return {
    track: ref,
    playedAtMs: Math.round(uts * 1000),
    precision: "exact",
    sourcePlayId: `${Math.round(uts)}:${ref.id}`,
  };
};

/** A loved track as a library item, with when it was loved where known. */
export const libraryTrack = (track: RecentTrack): LibraryTrack | null => {
  const ref = trackRef(track);

  if (ref.title.trim() === "" || ref.artists[0]?.trim() === "") return null;

  const uts = Number(track.date?.uts);

  return {
    track: ref,
    addedAt:
      Number.isFinite(uts) && uts > 0
        ? new Date(uts * 1000).toISOString()
        : null,
  };
};

/** A top track as a `TrackRef`; top lists call the artist field `name`. */
export const topTrackRef = (
  track: typeof TopTrack.Type,
): TrackRef => {
  const duration = Number(track.duration);

  return {
    service: "lastfm",
    id: trackId(track.artist.name, track.name, track.mbid),
    title: track.name,
    artists: [track.artist.name],
    album: null,
    durationMs:
      Number.isFinite(duration) && duration > 0
        ? Math.round(duration * 1000)
        : null,
    imageUrl: imageUrl(track.image),
    url: track.url ?? null,
  };
};

export const topAlbumRef = (album: typeof TopAlbum.Type): AlbumRef => ({
  service: "lastfm",
  id: trackId(album.artist.name, album.name, album.mbid),
  title: album.name,
  artists: [album.artist.name],
  imageUrl: imageUrl(album.image),
  url: album.url ?? null,
});

export const topArtistRef = (artist: typeof TopArtist.Type): ArtistRef => ({
  service: "lastfm",
  id:
    artist.mbid !== undefined && artist.mbid.trim() !== ""
      ? artist.mbid
      : `norm:${normalise(artist.name)}`,
  name: artist.name,
  imageUrl: imageUrl(artist.image),
  url: artist.url ?? null,
});

/** One page of scrobbles plus the counts that make paging possible. */
export interface RecentPage {
  readonly plays: readonly HistoryPlay[];
  readonly page: number;
  readonly totalPages: number;
  readonly total: number;
  /**
   * The newest scrobble time on a page, in seconds, so a sync can hand over
   * the cursor without re-reading the newest page.
   */
  readonly newestUts: number | null;
}

/** Maps one `user.getRecentTracks` payload, skipping the now-playing entry. */
export const recentPage = (
  response: typeof RecentTracksResponse.Type,
): RecentPage => {
  const tracks = response.recenttracks.track ?? [];
  const plays: HistoryPlay[] = [];
  let newestUts: number | null = null;

  for (const track of tracks) {
    const uts = Number(track.date?.uts);

    // The now-playing entry has no date and would otherwise become a play at
    // the epoch; `"@attr".nowplaying` is the explicit signal, the date is the
    // structural one.
    if (track["@attr"]?.nowplaying === "true") continue;

    const play = historyPlay(track);

    if (play === null) continue;

    plays.push(play);

    if (Number.isFinite(uts) && (newestUts === null || uts > newestUts)) {
      newestUts = uts;
    }
  }

  const attr = response.recenttracks["@attr"];

  return {
    plays,
    page: Number(attr.page ?? "1") || 1,
    totalPages: Number(attr.totalPages) || 0,
    total: Number(attr.total) || 0,
    newestUts,
  };
};

/** One page of loved tracks. */
export interface LovedPage {
  readonly items: readonly LibraryTrack[];
  readonly page: number;
  readonly totalPages: number;
}

/** Maps one loved-tracks page. */
export const lovedPage = (
  response: typeof LovedTracksResponse.Type,
): LovedPage => {
  const tracks = response.lovedtracks.track ?? [];
  const items: LibraryTrack[] = [];

  for (const track of tracks) {
    const item = libraryTrack(track);

    if (item !== null) items.push(item);
  }

  const attr = response.lovedtracks["@attr"];

  return {
    items,
    page: Number(attr.page ?? "1") || 1,
    totalPages: Number(attr.totalPages) || 0,
  };
};
