import { describe, expect, it } from "vitest";

import type { LimiterNamespace, LimiterStub } from "../limiter/client";
import { musicServices } from "./index";

/** The platform's opaque id, stood in for by its name. */
const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const limiter: LimiterStub = {
  acquire: async () => ({ kind: "granted", grantedAtMs: 0 }),
  report429: async () => ({ kind: "reported" }),
};

const namespace: LimiterNamespace = {
  idFromName: idOf,
  get: () => limiter,
};

/** Every binding the full service list needs; each test reads one service. */
const bindings = {
  SPOTIFY_CLIENT_ID: "client-id",
  SPOTIFY_CLIENT_SECRET: "client-secret",
  LASTFM_API_KEY: "lastfm-key",
  LASTFM_SHARED_SECRET: "lastfm-secret",
  GOOGLE_CLIENT_ID: "google-client-id",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
  SOUNDCLOUD_CLIENT_ID: "soundcloud-client-id",
  SOUNDCLOUD_CLIENT_SECRET: "soundcloud-client-secret",
  APPLE_TEAM_ID: "apple-team-id",
  APPLE_KEY_ID: "apple-key-id",
  APPLE_PRIVATE_KEY: "apple-private-key",
  APPLE_CLIENT_ID: "apple-client-id",
  APPLE_CLIENT_SECRET: "apple-client-secret",
  UPSTREAM_LIMITER: namespace,
};

describe("musicServices", () => {
  it("registers every implemented service in contract order", () => {
    const services = musicServices(bindings);

    expect(services.map((service) => service.id)).toEqual([
      "spotify",
      "apple-music",
      "lastfm",
      "youtube-music",
      "soundcloud",
    ]);
  });

  it("registers Spotify with the capabilities from the table", () => {
    const services = musicServices(bindings);

    expect(services[0]?.capabilities).toMatchObject({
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
    });
  });

  it("registers Apple Music with the capabilities from the table", () => {
    const services = musicServices(bindings);
    const apple = services.find((service) => service.id === "apple-music");

    expect(apple?.capabilities).toEqual({
      signIn: true,
      history: { api: "approx", backfill: false, fileImport: true },
      nowPlaying: false,
      topLists: "partial",
      library: {
        playlists: "readwrite",
        likedTracks: "readwrite",
        savedAlbums: "readwrite",
        followedArtists: "none",
      },
      catalog: { isrc: true, search: true },
      writeBatch: "batch",
    });
  });

  it("registers Last.fm with the capabilities from the table", () => {
    const services = musicServices(bindings);
    const lastfm = services.find((service) => service.id === "lastfm");

    expect(lastfm?.capabilities).toMatchObject({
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
    });
  });

  it("registers YouTube Music with the capabilities from the table", () => {
    const services = musicServices(bindings);
    const youtube = services.find((service) => service.id === "youtube-music");

    expect(youtube?.capabilities).toEqual({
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
    });
  });

  it("registers SoundCloud as a library-only service", () => {
    const services = musicServices(bindings);
    const soundcloud = services.find((service) => service.id === "soundcloud");

    expect(soundcloud?.capabilities).toMatchObject({
      signIn: true,
      history: { api: "none", backfill: false, fileImport: false },
      nowPlaying: false,
      topLists: "none",
      library: {
        playlists: "readwrite",
        likedTracks: "readwrite",
        savedAlbums: "readwrite",
        followedArtists: "readwrite",
      },
      catalog: { isrc: false, search: true },
      writeBatch: "whole-list",
    });
  });
});
