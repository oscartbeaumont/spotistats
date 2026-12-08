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
      UPSTREAM_LIMITER: namespace,
    });

    expect(services.map((service) => service.id)).toEqual(["spotify"]);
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
});
