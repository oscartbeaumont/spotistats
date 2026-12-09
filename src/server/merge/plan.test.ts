import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { JobEvent } from "~/api/jobs";

import {
  MergeFailure,
  runMergeAccounts,
  type MergeIo,
  type MergePage,
  type MergeStep,
} from "./plan";

/**
 * The merge plan is tested with a caching step and a fake io, so the order of
 * operations and its resume behaviour are visible without the platform. The
 * repositories and Durable Objects are exercised in `operations.test.ts`.
 */

interface Recorder {
  readonly calls: string[];
  readonly events: JobEvent[];
  readonly io: MergeIo;
  readonly step: MergeStep;
  readonly cache: Map<string, unknown>;
}

const makeRecorder = (
  options: {
    readonly plays?: readonly number[];
    readonly pages?: readonly MergePage[];
    readonly failOn?: string;
    readonly username?: "moved" | "held" | "none";
  } = {},
): Recorder => {
  const calls: string[] = [];
  const events: JobEvent[] = [];
  const cache = new Map<string, unknown>();
  let pageIndex = 0;

  /** Records a step's operation, or fails it when the test asks. */
  const record = <A>(
    name: string,
    run: () => Effect.Effect<A, MergeFailure>,
  ): Effect.Effect<A, MergeFailure> =>
    options.failOn === name
      ? Effect.fail(new MergeFailure({ message: `${name} broke` }))
      : run().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              calls.push(name);
            }),
          ),
        );

  const pages: readonly MergePage[] =
    options.pages ?? [{ nextCursor: null, inserted: 0, duplicates: 0, skipped: 0 }];

  const io: MergeIo = {
    verify: record("verify", () => Effect.void),
    countPlays: record("count", () =>
      Effect.succeed(options.plays?.length ?? 3),
    ),
    copyPage: () =>
      Effect.suspend(() =>
        record("copy", () => {
          const page = pages[pageIndex] ?? pages.at(-1);
          pageIndex += 1;

          return Effect.succeed(
            page ?? { nextCursor: null, inserted: 0, duplicates: 0, skipped: 0 },
          );
        }),
      ),
    moveIdentities: record("identities", () => Effect.succeed(1)),
    moveJobs: record("jobs", () => Effect.succeed(2)),
    deleteSessions: record("sessions", () => Effect.succeed(3)),
    settleUsername: record("username", () =>
      Effect.succeed(options.username ?? "moved"),
    ),
    deleteProfile: record("profile", () => Effect.succeed(true)),
    deleteHistory: record("history", () => Effect.void),
    deleteAccount: record("account", () => Effect.succeed(true)),
    publish: (event) =>
      Effect.sync(() => {
        events.push(event);
      }),
  };

  const step: MergeStep = {
    do: <A extends Rpc.Serializable<A>>(
      name: string,
      run: () => Effect.Effect<A, MergeFailure>,
    ) =>
      Effect.suspend(() => {
        if (cache.has(name)) {
          return Effect.succeed(cache.get(name) as A);
        }

        return Effect.map(run(), (value) => {
          cache.set(name, value);

          return value;
        });
      }),
  };

  return { calls, events, io, step, cache };
};

describe("account merge plan", () => {
  it("moves the connections before it copies, then finishes in order", async () => {
    const recorder = makeRecorder({
      plays: [1, 2, 3],
      pages: [
        { nextCursor: 10, inserted: 1, duplicates: 0, skipped: 0 },
        { nextCursor: null, inserted: 2, duplicates: 1, skipped: 0 },
      ],
    });

    const result = await Effect.runPromise(
      runMergeAccounts(recorder.io, recorder.step),
    );

    expect(result).toEqual({
      inserted: 3,
      duplicates: 1,
      skipped: 0,
      pages: 2,
      identities: 1,
      jobs: 2,
      sessions: 3,
      username: "moved",
    });
    expect(recorder.calls).toEqual([
      "verify",
      "count",
      "identities",
      "copy",
      "copy",
      "jobs",
      "sessions",
      "username",
      "profile",
      "history",
      "account",
    ]);
  });

  it("publishes the phase, per-page progress and the final result", async () => {
    const recorder = makeRecorder({
      plays: [1, 2, 3],
      pages: [
        { nextCursor: 10, inserted: 1, duplicates: 0, skipped: 0 },
        { nextCursor: null, inserted: 2, duplicates: 1, skipped: 0 },
      ],
    });

    await Effect.runPromise(runMergeAccounts(recorder.io, recorder.step));

    expect(recorder.events[0]).toEqual({ type: "phase", phase: "merge" });
    expect(
      recorder.events.filter((event) => event.type === "progress"),
    ).toEqual([
      {
        type: "progress",
        done: 1,
        total: 3,
        label: "Copied 1 of 3 plays",
      },
      {
        type: "progress",
        done: 3,
        total: 3,
        label: "Copied 3 of 3 plays",
      },
    ]);
    expect(recorder.events.at(-1)).toMatchObject({
      type: "done",
      result: { inserted: 3, duplicates: 1, username: "moved" },
    });
  });

  it("copies one empty page when the account has no history", async () => {
    const recorder = makeRecorder({ plays: [] });

    const result = await Effect.runPromise(
      runMergeAccounts(recorder.io, recorder.step),
    );

    expect(result.pages).toBe(1);
    expect(recorder.events.at(-1)).toMatchObject({
      type: "done",
      result: { inserted: 0 },
    });
  });

  it("stops before deleting anything when copying fails", async () => {
    const recorder = makeRecorder({
      failOn: "copy",
      pages: [{ nextCursor: null, inserted: 0, duplicates: 0, skipped: 0 }],
    });

    const outcome = await Effect.runPromise(
      Effect.result(runMergeAccounts(recorder.io, recorder.step)),
    );

    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "MergeFailure", message: "copy broke" },
    });
    expect(recorder.calls).not.toContain("history");
    expect(recorder.calls).not.toContain("account");
    expect(recorder.events.some((event) => event.type === "done")).toBe(false);
  });
});
