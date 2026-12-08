import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { JobEvent } from "~/api/jobs";

import type { HistoryPlay } from "../model";
import {
  BackfillFailure,
  runBackfill,
  type BackfillIo,
  type BackfillStep,
} from "./backfill";

/**
 * The orchestration is tested with a step double that caches by name, which is
 * exactly what a Workflow's step does. A run that fails half way is followed by
 * a second run over the same cache, proving finished pages are neither fetched
 * nor ingested again.
 */

const play = (id: string): HistoryPlay => ({
  track: {
    service: "lastfm",
    id,
    title: id,
    artists: ["M83"],
  },
  playedAtMs: 1_700_000_000_000,
  precision: "exact",
  sourcePlayId: id,
});

interface StepDouble {
  readonly step: BackfillStep;
  readonly calls: string[];
  /** Makes the next call to this step name fail, then clears itself. */
  failOn: string | null;
}

const cachingStep = (): StepDouble => {
  const cache = new Map<string, unknown>();
  const calls: string[] = [];
  const double: StepDouble = {
    failOn: null,
    calls,
    step: {
      do: (name, run) =>
        Effect.gen(function* () {
          calls.push(name);

          if (cache.has(name)) return cache.get(name) as never;

          if (double.failOn === name) {
            double.failOn = null;

            return yield* new BackfillFailure({
              message: `${name} failed`,
            });
          }

          const value = yield* run();

          cache.set(name, value);

          return value;
        }),
    },
  };

  return double;
};

interface IoDouble {
  readonly io: BackfillIo;
  readonly events: JobEvent[];
  readonly fetchedPages: number[];
  /** The upper bound each page read was given. */
  readonly bounds: number[];
  readonly state: { planCalls: number; cursor: string | null };
}

const ioDouble = (
  pages: Readonly<Record<number, readonly HistoryPlay[]>>,
  newestUts: number | null = 1_700_000_000,
): IoDouble => {
  const events: JobEvent[] = [];
  const fetchedPages: number[] = [];
  const bounds: number[] = [];
  const state = { planCalls: 0, cursor: null as string | null };
  const totalPages = Object.keys(pages).length;

  return {
    events,
    fetchedPages,
    bounds,
    state,
    io: {
      firstPage: () =>
        Effect.sync(() => {
          state.planCalls += 1;

          return {
            totalPages,
            total: 5,
            newestUts,
            to: 1_700_000_100,
          };
        }),
      page: (page, to) =>
        Effect.sync(() => {
          fetchedPages.push(page);
          bounds.push(to);

          return { plays: pages[page] ?? [] };
        }),
      ingest: (plays) =>
        Effect.succeed({
          inserted: plays.length,
          duplicates: 0,
          skipped: 0,
        }),
      publish: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
      advance: (cursor) =>
        Effect.sync(() => {
          state.cursor = cursor;
        }),
    },
  };
};

const pages = {
  1: [play("a")],
  2: [play("b"), play("c")],
  3: [play("d"), play("e")],
} as const;

describe("the Last.fm backfill", () => {
  it("walks from the oldest page to the newest", async () => {
    const step = cachingStep();
    const io = ioDouble(pages);

    const result = await Effect.runPromise(runBackfill(io.io, step.step));

    expect(step.calls).toEqual([
      "lastfm-pages",
      "lastfm-page-3",
      "lastfm-page-2",
      "lastfm-page-1",
    ]);
    expect(io.fetchedPages).toEqual([3, 2, 1]);
    expect(io.bounds).toEqual([
      1_700_000_100, 1_700_000_100, 1_700_000_100,
    ]);
    expect(result).toEqual({
      inserted: 5,
      duplicates: 0,
      skipped: 0,
      pages: 3,
      total: 5,
      cursor: "1700000000",
    });
  });

  it("publishes a phase, one progress event per page and the result", async () => {
    const step = cachingStep();
    const io = ioDouble(pages);

    await Effect.runPromise(runBackfill(io.io, step.step));

    expect(io.events[0]).toEqual({ type: "phase", phase: "backfill" });
    expect(io.events.slice(1, 4)).toEqual([
      { type: "progress", done: 1, total: 3, label: "Page 1 of 3" },
      { type: "progress", done: 2, total: 3, label: "Page 2 of 3" },
      { type: "progress", done: 3, total: 3, label: "Page 3 of 3" },
    ]);
    expect(io.events.at(-1)).toMatchObject({
      type: "done",
      result: { inserted: 5, pages: 3, cursor: "1700000000" },
    });
    expect(io.state.cursor).toBe("1700000000");
  });

  it("resumes after a failure without re-fetching finished pages", async () => {
    const step = cachingStep();
    const io = ioDouble(pages);

    step.failOn = "lastfm-page-2";

    const first = await Effect.runPromise(
      runBackfill(io.io, step.step).pipe(Effect.flip),
    );

    expect(first).toBeInstanceOf(BackfillFailure);
    expect(io.fetchedPages).toEqual([3]);

    const result = await Effect.runPromise(runBackfill(io.io, step.step));

    // Page 3 came from the step cache; only pages 2 and 1 were read again,
    // and both from the window the cached plan pinned.
    expect(io.fetchedPages).toEqual([3, 2, 1]);
    expect(io.bounds).toEqual([
      1_700_000_100, 1_700_000_100, 1_700_000_100,
    ]);
    expect(step.calls).toEqual([
      "lastfm-pages",
      "lastfm-page-3",
      "lastfm-page-2",
      // The second run asks the cache again; only the stored value comes back.
      "lastfm-pages",
      "lastfm-page-3",
      "lastfm-page-2",
      "lastfm-page-1",
    ]);
    expect(io.state.planCalls).toBe(1);
    expect(result.inserted).toBe(5);
  });

  it("finishes an account with no scrobbles without walking pages", async () => {
    const step = cachingStep();
    const io = ioDouble({}, null);

    const result = await Effect.runPromise(runBackfill(io.io, step.step));

    expect(step.calls).toEqual(["lastfm-pages"]);
    expect(result).toEqual({
      inserted: 0,
      duplicates: 0,
      skipped: 0,
      pages: 0,
      total: 5,
      cursor: null,
    });
    expect(io.state.cursor).toBeNull();
  });
});
