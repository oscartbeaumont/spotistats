import { describe, expect, it } from "vitest";

import { isReservedUsername, reservedUsernames } from "./reservedUsernames";
import { appPaths } from "./routes";

describe("reservedUsernames", () => {
  it("is alphabetical", () => {
    expect(reservedUsernames).toEqual([...reservedUsernames].sort());
  });

  it("is lowercase and has no duplicates", () => {
    expect(reservedUsernames).toEqual([
      ...new Set(reservedUsernames.map((name) => name.toLowerCase())),
    ]);
  });

  it("only holds names the grammar could produce", () => {
    for (const name of reservedUsernames) {
      expect(name).toMatch(/^[a-z0-9._]+$/);
    }
  });

  it("reserves the first segment of every route", () => {
    const segments = appPaths.flatMap((path) =>
      path.split("/").filter((segment) => segment.length > 0),
    );

    for (const segment of segments) {
      expect(isReservedUsername(segment)).toBe(true);
    }
  });

  it("reserves the documented system, staff and service names", () => {
    for (const name of [
      "admin",
      "administrator",
      "abuse",
      "postmaster",
      "webmaster",
      "moderator",
      "official",
      "verified",
      "billing",
      "security",
      "everyplay",
      "spotistats",
      "spotify",
      "applemusic",
      "youtubemusic",
      "lastfm",
      "soundcloud",
      "tidal",
      "deezer",
      "oscar",
      "oscartbeaumont",
      "null",
      "undefined",
      "u",
      "me",
    ]) {
      expect(isReservedUsername(name)).toBe(true);
    }
  });

  it("leaves ordinary names free", () => {
    for (const name of ["melody", "oscar-music", "lofi"]) {
      expect(isReservedUsername(name)).toBe(false);
    }
  });
});
