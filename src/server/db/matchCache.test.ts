import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MatchCache,
  type MatchCacheService,
  youtubeMatchCacheMaxAgeMs,
} from "./matchCache";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withMatchCache = withService(MatchCache, MatchCache.layer);

const run = <A, E>(
  program: (cache: MatchCacheService) => Effect.Effect<A, E>,
) => withMatchCache(test, program);

const entry = {
  sourceKey: "isrc:USRC17607839",
  targetService: "apple-music",
  targetId: "1440857781",
  confidence: 0.98,
  updatedAt: 1_000,
};

const entryCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM match_cache")
      .get() as { count: number }
  ).count;

describe("MatchCache", () => {
  it("misses an unknown key", async () => {
    const cached = await run((cache) => cache.get("isrc:unknown", "spotify"));

    expect(cached).toBeNull();
  });

  it("stores and reads a match", async () => {
    await run((cache) => cache.put(entry));

    const cached = await run((cache) =>
      cache.get("isrc:USRC17607839", "apple-music"),
    );

    expect(cached).toEqual(entry);
  });

  it("keys matches by target service", async () => {
    await run((cache) =>
      Effect.gen(function* () {
        yield* cache.put(entry);
        yield* cache.put({ ...entry, targetService: "spotify", targetId: "4uLU6hMCjMI75M1A2tKUQC" });
      }),
    );

    const [apple, spotify] = await run((cache) =>
      Effect.all([
        cache.get("isrc:USRC17607839", "apple-music"),
        cache.get("isrc:USRC17607839", "spotify"),
      ]),
    );

    expect(apple?.targetId).toBe("1440857781");
    expect(spotify?.targetId).toBe("4uLU6hMCjMI75M1A2tKUQC");
    expect(entryCount()).toBe(2);
  });

  it("serves a YouTube answer for 30 days and then forgets it", async () => {
    const youtube = {
      ...entry,
      targetService: "youtube-music",
      targetId: "dQw4w9WgXcQ",
    };
    const day = 24 * 60 * 60 * 1000;

    await run((cache) => cache.put(youtube));

    const lastValidDay = await run((cache) =>
      cache.get(youtube.sourceKey, "youtube-music", {
        now: youtube.updatedAt + youtubeMatchCacheMaxAgeMs - 1,
      }),
    );
    const atTheLimit = await run((cache) =>
      cache.get(youtube.sourceKey, "youtube-music", {
        now: youtube.updatedAt + youtubeMatchCacheMaxAgeMs,
      }),
    );

    expect(youtubeMatchCacheMaxAgeMs).toBe(30 * day);
    expect(lastValidDay).toEqual(youtube);
    // YouTube's API terms stop a stored answer being kept after 30 days, so an
    // expired read deletes it rather than only ignoring it.
    expect(atTheLimit).toBeNull();
    expect(entryCount()).toBe(0);
  });

  it("keeps answers for services without a retention limit", async () => {
    await run((cache) => cache.put(entry));

    const cached = await run((cache) =>
      cache.get(entry.sourceKey, "apple-music", { now: 10 ** 12 }),
    );

    expect(cached).toEqual(entry);
  });

  it("overwrites a match when it is rematched", async () => {
    await run((cache) => cache.put(entry));
    await run((cache) =>
      cache.put({
        ...entry,
        targetId: "different",
        confidence: 0.91,
        updatedAt: 2_000,
      }),
    );

    const cached = await run((cache) =>
      cache.get("isrc:USRC17607839", "apple-music"),
    );

    expect(cached?.targetId).toBe("different");
    expect(cached?.confidence).toBe(0.91);
    expect(cached?.updatedAt).toBe(2_000);
    expect(entryCount()).toBe(1);
  });
});
