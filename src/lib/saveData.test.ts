import { describe, expect, it } from "vitest";

import { withholdsSavedAlbums } from "./saveData";

const options = (
  kind: "tracks" | "albums",
  saveData: boolean,
  loadAnyway = false,
) => ({ kind, saveData, loadAnyway });

describe("withholdsSavedAlbums", () => {
  it("withholds Saved Albums while data saver is on", () => {
    expect(withholdsSavedAlbums(options("albums", true))).toBe(true);
  });

  it("loads when the user opts in", () => {
    expect(withholdsSavedAlbums(options("albums", true, true))).toBe(false);
  });

  it("never withholds top tracks", () => {
    expect(withholdsSavedAlbums(options("tracks", true))).toBe(false);
  });

  it("loads when data saver is off", () => {
    expect(withholdsSavedAlbums(options("albums", false))).toBe(false);
  });
});
