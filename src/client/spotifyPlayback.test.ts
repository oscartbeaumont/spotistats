import { describe, expect, it } from "vitest";

import type { TopPage } from "~/api";

import {
  playbackPeriod,
  spotifyTrackUri,
  trackUrisFromTopPage,
} from "./spotifyPlayback";

const trackRow = (
  trackId: string,
  service: "spotify" | "lastfm" | null = "spotify",
) =>
  ({
    type: "track" as const,
    service,
    trackId,
    name: `Track ${trackId}`,
    artistNames: "An Artist",
    album: null,
    imageUrl: null,
    externalUrl: null,
    listens: null,
  });

const page = (rows: TopPage["rows"]): TopPage => ({
  kind: "tracks",
  source: "spotify",
  rows,
  hasMore: false,
  nextOffset: null,
  total: null,
});

describe("spotifyTrackUri", () => {
  it("names a Spotify track", () => {
    expect(spotifyTrackUri("4uLU6hMCjMI75M1A2tKUQC")).toBe(
      "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    );
  });
});

describe("trackUrisFromTopPage", () => {
  it("keeps Spotify tracks in ranking order", () => {
    expect(
      trackUrisFromTopPage(page([trackRow("a"), trackRow("b"), trackRow("c")])),
    ).toEqual(["spotify:track:a", "spotify:track:b", "spotify:track:c"]);
  });

  it("drops rows another service owns", () => {
    expect(
      trackUrisFromTopPage(page([trackRow("a"), trackRow("b", "lastfm")])),
    ).toEqual(["spotify:track:a"]);
  });

  it("drops a missing id and a repeated id", () => {
    expect(
      trackUrisFromTopPage(page([trackRow("a"), trackRow("a"), trackRow("")])),
    ).toEqual(["spotify:track:a"]);
  });

  it("drops artist and album rows", () => {
    const rows: TopPage["rows"] = [
      trackRow("a"),
      {
        type: "artist",
        service: "spotify",
        name: "An Artist",
        imageUrl: null,
        externalUrl: null,
        listens: null,
        tracks: null,
      },
      {
        type: "album",
        service: "spotify",
        name: "An Album",
        artistNames: "An Artist",
        imageUrl: null,
        externalUrl: null,
        listens: null,
        tracks: null,
      },
    ];

    expect(trackUrisFromTopPage(page(rows))).toEqual(["spotify:track:a"]);
  });

  it("is empty when the period has no Spotify tracks", () => {
    expect(trackUrisFromTopPage(page([]))).toEqual([]);
  });
});

describe("playbackPeriod", () => {
  it("keeps the fixed ranges and their custom window", () => {
    expect(playbackPeriod({ range: "30d" })).toEqual({
      range: "30d",
      from: undefined,
      to: undefined,
    });
    expect(playbackPeriod({ range: "6m" })).toEqual({
      range: "6m",
      from: undefined,
      to: undefined,
    });
    expect(playbackPeriod({ range: "1y" })).toEqual({
      range: "1y",
      from: undefined,
      to: undefined,
    });
    expect(playbackPeriod({ range: "all" })).toEqual({
      range: "all",
      from: undefined,
      to: undefined,
    });
    expect(
      playbackPeriod({ range: "custom", from: "2026-11-09", to: "2026-12-08" }),
    ).toEqual({
      range: "custom",
      from: "2026-11-09",
      to: "2026-12-08",
    });
  });

  it("leaves a 7-day range without a week as the last seven days", () => {
    expect(playbackPeriod({ range: "7d" })).toEqual({
      range: "7d",
      from: undefined,
      to: undefined,
    });
  });

  it("turns a selected week into that Monday-to-Sunday window", () => {
    expect(playbackPeriod({ range: "7d", week: "2026-11-30" })).toEqual({
      range: "custom",
      from: "2026-11-30",
      to: "2026-12-06",
    });
  });

  it("crosses a month and a year boundary", () => {
    expect(playbackPeriod({ range: "7d", week: "2026-12-28" })).toEqual({
      range: "custom",
      from: "2026-12-28",
      to: "2027-01-03",
    });
    expect(playbackPeriod({ range: "7d", week: "2026-02-23" })).toEqual({
      range: "custom",
      from: "2026-02-23",
      to: "2026-03-01",
    });
  });

  it("ignores an impossible week and falls back to the range", () => {
    expect(playbackPeriod({ range: "7d", week: "nonsense" })).toEqual({
      range: "7d",
      from: undefined,
      to: undefined,
    });
  });
});
