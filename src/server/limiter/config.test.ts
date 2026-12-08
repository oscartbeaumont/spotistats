import { describe, expect, it } from "vitest";

import { ServiceId } from "~/api";

import {
  isServiceId,
  MAX_PAUSE_MS,
  SERVICE_LIMITS,
  YOUTUBE_UNIT_COSTS,
  youtubeCost,
} from "./config";

describe("service limits", () => {
  it("has exactly one limit per music service", () => {
    expect(Object.keys(SERVICE_LIMITS).sort()).toEqual(
      [...ServiceId.literals].sort(),
    );
  });

  it("matches the starting rates in ARCHITECTURE §6.4", () => {
    expect(SERVICE_LIMITS.spotify.requestsPerSecond).toBe(8);
    expect(SERVICE_LIMITS["apple-music"].requestsPerSecond).toBe(10);
    expect(SERVICE_LIMITS["youtube-music"].requestsPerSecond).toBe(5);
    expect(SERVICE_LIMITS.lastfm.requestsPerSecond).toBe(4);
    expect(SERVICE_LIMITS.soundcloud.requestsPerSecond).toBe(5);
  });

  it("only meters units for YouTube", () => {
    for (const [service, limit] of Object.entries(SERVICE_LIMITS)) {
      expect(limit.dailyUnits).toBe(service === "youtube-music" ? 10_000 : null);
      expect(limit.interactiveReserveUnits).toBe(
        service === "youtube-music" ? 1_000 : 0,
      );
    }
  });

  it("starts with a burst above the sustained rate", () => {
    for (const limit of Object.values(SERVICE_LIMITS)) {
      expect(limit.burst).toBeGreaterThanOrEqual(limit.requestsPerSecond);
    }
  });
});

describe("YouTube unit costs", () => {
  it("matches the quota table in ARCHITECTURE §6.4", () => {
    expect(youtubeCost("search.list")).toBe(100);
    expect(youtubeCost("playlistItems.insert")).toBe(50);
    expect(youtubeCost("playlists.insert")).toBe(50);
    expect(youtubeCost("videos.rate")).toBe(50);
    expect(youtubeCost("subscriptions.insert")).toBe(50);
    expect(youtubeCost("*.list")).toBe(1);
    expect(Object.values(YOUTUBE_UNIT_COSTS)).toEqual([
      100, 50, 50, 50, 50, 1,
    ]);
  });

  it("never charges less than one unit", () => {
    for (const cost of Object.values(YOUTUBE_UNIT_COSTS)) {
      expect(cost).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("isServiceId", () => {
  it("accepts every service and nothing else", () => {
    for (const service of ServiceId.literals) expect(isServiceId(service)).toBe(true);
    expect(isServiceId("tidal")).toBe(false);
    expect(isServiceId("")).toBe(false);
  });
});

describe("MAX_PAUSE_MS", () => {
  it("caps a reported 429 at fifteen minutes", () => {
    expect(MAX_PAUSE_MS).toBe(15 * 60 * 1000);
  });
});