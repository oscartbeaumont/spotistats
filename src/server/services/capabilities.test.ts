import { Effect, Option, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { SERVICE_IDS } from "../flags";
import {
  CAPABILITIES,
  capabilitiesOf,
  deriveCapabilities,
} from "./capabilities";
import type { Catalog, HistorySource, LibraryWriter, TopSource } from "./MusicService";
import { emptyReader, fakeService } from "./testDoubles";

/**
 * The capability table is the ARCHITECTURE §6.3 table; these tests pin the
 * rows that decide what the UI offers and what a transfer may attempt.
 */
describe("the capability table", () => {
  it("has an entry for every service", () => {
    expect(Object.keys(CAPABILITIES).sort()).toEqual([...SERVICE_IDS].sort());
  });

  it("matches the documented rows", () => {
    expect(CAPABILITIES.spotify.history).toEqual({
      api: "exact",
      backfill: false,
      fileImport: true,
    });
    expect(CAPABILITIES["apple-music"].history.api).toBe("approx");
    expect(CAPABILITIES["youtube-music"].history.api).toBe("none");
    expect(CAPABILITIES.lastfm.history).toEqual({
      api: "exact",
      backfill: true,
      fileImport: false,
    });
    expect(CAPABILITIES.soundcloud.history.api).toBe("none");
  });

  it("records the library categories each service really has", () => {
    expect(CAPABILITIES.spotify.library).toEqual({
      playlists: "readwrite",
      likedTracks: "readwrite",
      savedAlbums: "readwrite",
      followedArtists: "readwrite",
    });
    expect(CAPABILITIES["youtube-music"].library.savedAlbums).toBe("none");
    expect(CAPABILITIES["apple-music"].library.followedArtists).toBe("none");
    expect(CAPABILITIES.lastfm.library).toEqual({
      playlists: "none",
      likedTracks: "readwrite",
      savedAlbums: "none",
      followedArtists: "none",
    });
    expect(CAPABILITIES.soundcloud.library.savedAlbums).toBe("readwrite");
  });

  it("records native rankings, now playing and catalog support", () => {
    expect(CAPABILITIES.spotify.topLists).toBe("full");
    expect(CAPABILITIES["apple-music"].topLists).toBe("partial");
    expect(CAPABILITIES.lastfm.nowPlaying).toBe(true);
    expect(CAPABILITIES["youtube-music"].catalog).toEqual({
      isrc: false,
      search: true,
    });
    expect(CAPABILITIES.lastfm.catalog).toEqual({ isrc: false, search: false });
    expect(CAPABILITIES.soundcloud.writeBatch).toBe("whole-list");
    expect(CAPABILITIES["youtube-music"].writeBatch).toBe("single");
  });

  it("answers for a service even before this build implements it", () => {
    expect(capabilitiesOf("lastfm")).toBe(CAPABILITIES.lastfm);
  });
});

describe("deriving capabilities from the parts a service has", () => {
  it("reports only reading when only a reader is implemented", () => {
    const service = fakeService("spotify", {
      libraryRead: Option.some(emptyReader),
    });

    expect(service.capabilities.library).toEqual({
      playlists: "read",
      likedTracks: "read",
      savedAlbums: "read",
      followedArtists: "read",
    });
    expect(service.capabilities.writeBatch).toBe("none");
    expect(service.capabilities.history.api).toBe("none");
    expect(service.capabilities.nowPlaying).toBe(false);
    expect(service.capabilities.topLists).toBe("none");
    expect(service.capabilities.catalog).toEqual({ isrc: false, search: false });
  });

  it("reports writing only when both the reader and writer exist", () => {
    const writer: LibraryWriter = {
      createPlaylist: () =>
        Effect.succeed({
          service: "spotify",
          id: "new-playlist",
          name: "New",
          ownedByUser: true,
        }),
      addToPlaylist: () => Effect.void,
      likeTracks: () => Effect.void,
      saveAlbums: () => Effect.void,
      followArtists: () => Effect.void,
    };

    const derived = deriveCapabilities(
      {
        id: "spotify",
        auth: fakeService("spotify").auth,
        history: Option.none(),
        backfill: Option.none(),
        nowPlaying: Option.none(),
        top: Option.none(),
        libraryRead: Option.none(),
        libraryWrite: Option.some(writer),
        catalog: Option.none(),
      },
      CAPABILITIES.spotify,
    );

    // A writer without a reader cannot be offered: matching needs the read.
    expect(derived.library.playlists).toBe("none");
    expect(derived.writeBatch).toBe("batch");
  });

  it("keeps categories the table says do not exist", () => {
    const service = fakeService("youtube-music", {
      libraryRead: Option.some(emptyReader),
    });

    expect(service.capabilities.library.savedAlbums).toBe("none");
    expect(service.capabilities.library.playlists).toBe("read");
  });

  it("takes precision, ranking scope and catalog support from the parts", () => {
    const history: HistorySource = {
      precision: "approx",
      fetchSince: () => Stream.empty,
    };
    const top: TopSource = { scope: "partial", top: () => Stream.empty };
    const catalog: Catalog = {
      supportsIsrc: false,
      byIsrc: () => Effect.succeedNone,
      search: () => Stream.empty,
    };

    const derived = deriveCapabilities(
      {
        id: "apple-music",
        auth: fakeService("apple-music").auth,
        history: Option.some(history),
        backfill: Option.none(),
        nowPlaying: Option.none(),
        top: Option.some(top),
        libraryRead: Option.none(),
        libraryWrite: Option.none(),
        catalog: Option.some(catalog),
      },
      CAPABILITIES["apple-music"],
    );

    expect(derived.history.api).toBe("approx");
    expect(derived.topLists).toBe("partial");
    expect(derived.catalog).toEqual({ isrc: false, search: true });
  });
});