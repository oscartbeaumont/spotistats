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

describe("musicServices", () => {
  it("registers Spotify with the capabilities from the table", () => {
    const services = musicServices({
      SPOTIFY_CLIENT_ID: "client-id",
      SPOTIFY_CLIENT_SECRET: "client-secret",
      LASTFM_API_KEY: "lastfm-key",
      LASTFM_SHARED_SECRET: "lastfm-secret",
      UPSTREAM_LIMITER: namespace,
    });

    expect(services.map((service) => service.id)).toEqual([
      "spotify",
      "lastfm",
    ]);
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

  it("registers Last.fm with the capabilities from the table", () => {
    const services = musicServices({
      SPOTIFY_CLIENT_ID: "client-id",
      SPOTIFY_CLIENT_SECRET: "client-secret",
      LASTFM_API_KEY: "lastfm-key",
      LASTFM_SHARED_SECRET: "lastfm-secret",
      UPSTREAM_LIMITER: namespace,
    });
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
});
