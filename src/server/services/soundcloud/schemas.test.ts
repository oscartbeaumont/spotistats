import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { Playlist, Playlists, TokenResponse, Track, Tracks } from "./schemas";

/** Decodes a fixture and fails the test with the decoder's message. */
const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
): S["Type"] =>
  Schema.decodeUnknownSync(schema)(value);

describe("Track", () => {
  it("decodes a track with only the fields SoundCloud always sends", () => {
    const decoded = decode(Track, {
      urn: "soundcloud:tracks:1",
      title: "Some title",
    });

    expect(decoded).toMatchObject({
      urn: "soundcloud:tracks:1",
      title: "Some title",
    });
    expect(decoded.artwork_url).toBeUndefined();
    expect(decoded.user).toBeUndefined();
  });

  it("does not require a title, so the mapper can skip the item", () => {
    const decoded = decode(Track, { urn: "soundcloud:tracks:1" });

    expect(decoded.title).toBeUndefined();
  });

  it("accepts null artwork, a missing ISRC and both ISRC locations", () => {
    const decoded = decode(Track, {
      urn: "soundcloud:tracks:1",
      title: "Some title",
      artwork_url: null,
      isrc: null,
      publisher_metadata: { isrc: "USRC17607839" },
      user: { urn: "soundcloud:users:1", username: "ada" },
    });

    expect(decoded.publisher_metadata?.isrc).toBe("USRC17607839");
    expect(decoded.user?.username).toBe("ada");
  });
});

describe("Playlist", () => {
  it("decodes an album's EAN and playlist type", () => {
    const decoded = decode(Playlist, {
      urn: "soundcloud:playlists:1",
      title: "An album",
      playlist_type: "album",
      ean: "0886919898623",
      sharing: "public",
    });

    expect(decoded.playlist_type).toBe("album");
    expect(decoded.ean).toBe("0886919898623");
  });

  it("decodes an unset description and artwork as null", () => {
    const decoded = decode(Playlist, {
      urn: "soundcloud:playlists:1",
      title: "A playlist",
      description: null,
      artwork_url: null,
    });

    expect(decoded.description).toBeNull();
    expect(decoded.artwork_url).toBeNull();
  });
});

describe("collection envelopes", () => {
  it("decodes a page without next_href", () => {
    const decoded = decode(Playlists, {
      collection: [
        { urn: "soundcloud:playlists:1", title: "One" },
        { urn: "soundcloud:playlists:2", title: "Two" },
      ],
    });

    expect(decoded.collection).toHaveLength(2);
    expect(decoded.next_href).toBeUndefined();
  });

  it("decodes an empty page", () => {
    const decoded = decode(Tracks, { collection: [] });

    expect(decoded.collection).toEqual([]);
  });
});

describe("TokenResponse", () => {
  it("decodes the documented token body", () => {
    const decoded = decode(TokenResponse, {
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3599,
      scope: "",
      token_type: "bearer",
    });

    expect(decoded).toMatchObject({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3599,
    });
  });
});
