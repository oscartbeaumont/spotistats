import { Option } from "effect";

import type { Capabilities, LibraryAccess, ServiceId } from "~/api";

import type { MusicService, MusicServiceParts } from "./MusicService";

/**
 * What each service can do, as data (ARCHITECTURE §6.3).
 *
 * The interface's optional parts say what a build *can* do; this table says
 * what the five services *should* do, so a service that forgets to wire up its
 * library is visible as a difference rather than a runtime surprise. The
 * shared `Capabilities` schema lives in `~/api` because `GET /api/config`
 * carries it to the client.
 */

export { Capabilities } from "~/api";

/**
 * The capability table.
 *
 * `writeBatch` mirrors the table's "Write batching" row: `batch` services take
 * many items per request, `single` one, and SoundCloud replaces a whole list
 * with one `PUT`. A read-only service derives to `none` in
 * `deriveCapabilities` regardless of what the table says.
 */
export const CAPABILITIES = {
  spotify: {
    signIn: true,
    history: { api: "exact", backfill: false, fileImport: true },
    nowPlaying: true,
    topLists: "full",
    library: {
      playlists: "readwrite",
      likedTracks: "readwrite",
      savedAlbums: "readwrite",
      followedArtists: "readwrite",
    },
    catalog: { isrc: true, search: true },
    writeBatch: "batch",
  },
  "apple-music": {
    signIn: true,
    // The recent-items poll has no timestamps; the privacy export is exact.
    history: { api: "approx", backfill: false, fileImport: true },
    nowPlaying: false,
    // Only heavy rotation, not the full set of ranges.
    topLists: "partial",
    library: {
      playlists: "readwrite",
      likedTracks: "readwrite",
      savedAlbums: "readwrite",
      followedArtists: "none",
    },
    catalog: { isrc: true, search: true },
    writeBatch: "batch",
  },
  "youtube-music": {
    signIn: true,
    history: { api: "none", backfill: false, fileImport: true },
    nowPlaying: false,
    topLists: "none",
    library: {
      playlists: "readwrite",
      likedTracks: "readwrite",
      savedAlbums: "none",
      followedArtists: "readwrite",
    },
    catalog: { isrc: false, search: true },
    writeBatch: "single",
  },
  lastfm: {
    signIn: true,
    history: { api: "exact", backfill: true, fileImport: false },
    nowPlaying: true,
    topLists: "full",
    library: {
      playlists: "none",
      likedTracks: "readwrite",
      savedAlbums: "none",
      followedArtists: "none",
    },
    catalog: { isrc: false, search: false },
    writeBatch: "single",
  },
  soundcloud: {
    signIn: true,
    history: { api: "none", backfill: false, fileImport: false },
    nowPlaying: false,
    topLists: "none",
    // SoundCloud calls saved albums "liked playlists of type album".
    library: {
      playlists: "readwrite",
      likedTracks: "readwrite",
      savedAlbums: "readwrite",
      followedArtists: "readwrite",
    },
    catalog: { isrc: false, search: true },
    writeBatch: "whole-list",
  },
} as const satisfies Record<ServiceId, Capabilities>;

/** The table entry for a service, whether or not this build implements it. */
export const capabilitiesOf = (service: ServiceId): Capabilities =>
  CAPABILITIES[service];

/**
 * Narrows a table entry to the parts a service actually has.
 *
 * A category the service cannot read is `none` even if the implementation
 * carries a method for it, and a category with only a reader is `read` rather
 * than `readwrite`. The table still decides which categories exist at all
 * (YouTube has a reader for playlists but no saved albums), so the two cannot
 * disagree about a supported feature.
 */
export const deriveCapabilities = (
  parts: MusicServiceParts,
  base: Capabilities,
): Capabilities => {
  const canRead = Option.isSome(parts.libraryRead);
  const canWrite = Option.isSome(parts.libraryWrite);
  const catalog = Option.getOrNull(parts.catalog);

  const category = (supportedInTable: LibraryAccess): LibraryAccess => {
    if (supportedInTable === "none") return "none";
    if (canRead && canWrite) return "readwrite";

    return canRead ? "read" : "none";
  };

  return {
    signIn: base.signIn,
    history: {
      api: Option.match(parts.history, {
        onNone: () => "none" as const,
        onSome: (history) => history.precision,
      }),
      backfill: Option.isSome(parts.backfill),
      fileImport: base.history.fileImport,
    },
    nowPlaying: Option.isSome(parts.nowPlaying),
    topLists: Option.match(parts.top, {
      onNone: () => "none" as const,
      onSome: (top) => top.scope,
    }),
    library: {
      playlists: category(base.library.playlists),
      likedTracks: category(base.library.likedTracks),
      savedAlbums: category(base.library.savedAlbums),
      followedArtists: category(base.library.followedArtists),
    },
    catalog: {
      isrc: catalog !== null && catalog.supportsIsrc && base.catalog.isrc,
      search: catalog !== null && base.catalog.search,
    },
    writeBatch: canWrite ? base.writeBatch : "none",
  };
};

/**
 * Builds a service and derives its capabilities from the parts it has.
 *
 * Implementations use this instead of hand-writing capabilities, so adding a
 * reader automatically advertises reading and forgetting a writer cannot
 * advertise writing.
 */
export const defineMusicService = (parts: MusicServiceParts): MusicService => ({
  ...parts,
  capabilities: deriveCapabilities(parts, CAPABILITIES[parts.id]),
});
