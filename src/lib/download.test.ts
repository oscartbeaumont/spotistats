import { describe, expect, it } from "vitest";

import { csvCell, missingPlaylistsReport, safeFileName } from "./download";

describe("csvCell", () => {
  it("leaves ordinary values alone", () => {
    expect(csvCell("Midnight City")).toBe("Midnight City");
    expect(csvCell(123)).toBe("123");
    expect(csvCell(-6)).toBe("-6");
    expect(csvCell(-6.5)).toBe("-6.5");
  });

  it("quotes values with separators", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("a\rb")).toBe('"a\rb"');
  });

  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=cmd|'/c calc'!A0")).toBe("'=cmd|'/c calc'!A0");
    expect(csvCell("+1+1")).toBe("'+1+1");
    expect(csvCell("-1+1")).toBe("'-1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });
});

describe("missingPlaylistsReport", () => {
  it("lists each skipped playlist with its reason", () => {
    expect(
      missingPlaylistsReport([
        { name: "Focus", reason: "Spotistats: 400" },
        { name: "A/B", reason: "Spotify is rate limiting this account." },
      ]),
    ).toBe(
      "Playlists missing from this backup:\n\nFocus — Spotistats: 400\nA/B — Spotify is rate limiting this account.\n",
    );
  });
});

describe("safeFileName", () => {
  it("keeps ordinary names", () => {
    expect(safeFileName("Liked Songs")).toBe("Liked Songs");
  });

  it("removes path traversal and separators", () => {
    expect(safeFileName("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeFileName(String.raw`a/b\c`)).toBe("a_b_c");
  });

  it("falls back when the name is empty", () => {
    expect(safeFileName("...")).toBe("untitled");
  });
});
