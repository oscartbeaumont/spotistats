import { describe, expect, it } from "vitest";

import { CAPABILITIES } from "../services/capabilities";
import { validateBackup } from "./backups";

/**
 * The server-side backup selection rules (T21 step 1). The Library page will
 * disable the same checkboxes from the same capacities, so these cases are the
 * contract between the two.
 */

const none = {
  playlists: false,
  likedTracks: false,
  savedAlbums: false,
  followedArtists: false,
  history: false,
};

describe("validateBackup", () => {
  it("asks for at least one category", () => {
    expect(validateBackup(none, CAPABILITIES.spotify)).toEqual({
      kind: "invalid",
      message: "Choose at least one thing to back up.",
    });
  });

  it("allows history on its own, because UserStore holds it", () => {
    expect(
      validateBackup({ ...none, history: true }, CAPABILITIES.spotify),
    ).toBeNull();
  });

  it("refuses a service with no library reader", () => {
    expect(validateBackup({ ...none, playlists: true }, null)).toEqual({
      kind: "unsupported",
      capability: "library",
    });
  });

  it("allows Last.fm's loved tracks but not its playlists", () => {
    expect(
      validateBackup(
        { ...none, likedTracks: true },
        CAPABILITIES.lastfm,
      ),
    ).toBeNull();
    expect(
      validateBackup({ ...none, playlists: true }, CAPABILITIES.lastfm),
    ).toEqual({ kind: "unsupported", capability: "playlists" });
  });

  it("refuses a category the service never had", () => {
    expect(
      validateBackup(
        { ...none, savedAlbums: true },
        CAPABILITIES["youtube-music"],
      ),
    ).toEqual({ kind: "unsupported", capability: "saved albums" });
  });

  it("accepts every category Spotify can read", () => {
    expect(
      validateBackup(
        {
          playlists: true,
          likedTracks: true,
          savedAlbums: true,
          followedArtists: true,
          history: true,
        },
        CAPABILITIES.spotify,
      ),
    ).toBeNull();
  });
});
