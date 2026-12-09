import { describe, expect, it } from "vitest";

import type { MigrateUserReport } from "./report";
import {
  applyStartFailures,
  initialSchedulerState,
  migrationConcurrency,
  migrationJobId,
  planCycle,
  type SchedulerState,
  type SlotOutcome,
} from "./scheduler";

const succeeded = (spotifyUserId: string): MigrateUserReport => ({
  spotifyUserId,
  status: "succeeded",
  accountId: `account-${spotifyUserId}`,
  legacyListens: 10,
  migratedPlays: 10,
  duplicates: 0,
  skipped: 0,
  legacyListeningMs: 1_000,
  migratedListeningMs: 1_000,
  countsMatch: true,
  listeningMsMatch: true,
  error: null,
  durationMs: 5,
});

const users = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `user-${index}`);

/** Runs the workflow's cycle loop in memory, recording every start. */
const simulate = (
  userList: ReadonlyArray<string>,
  finishAfter: (spotifyUserId: string, cycle: number) => number,
  options: { limit?: number; reject?: ReadonlySet<string> } = {},
) => {
  const limit = options.limit ?? migrationConcurrency;
  const started: string[] = [];
  const startedAt = new Map<string, number>();
  let state: SchedulerState = initialSchedulerState;
  let cycle = 0;

  for (;;) {
    const outcomes = new Map<string, SlotOutcome>();

    for (const spotifyUserId of state.active) {
      const start = startedAt.get(spotifyUserId) ?? cycle;
      const finish = finishAfter(spotifyUserId, start);

      outcomes.set(
        spotifyUserId,
        cycle >= finish
          ? { kind: "done", report: succeeded(spotifyUserId) }
          : { kind: "active" },
      );
    }

    const planned = planCycle(state, userList, outcomes, limit);
    const failures = new Map<string, string>();

    for (const spotifyUserId of planned.starts) {
      started.push(spotifyUserId);
      startedAt.set(spotifyUserId, cycle);

      if (options.reject?.has(spotifyUserId) === true) {
        failures.set(spotifyUserId, "could not start");
      }
    }

    state = applyStartFailures(planned.state, failures);
    cycle += 1;

    expect(started.length).toBe(new Set(started).size);
    expect(state.active.length).toBeLessThanOrEqual(limit);

    if (state.nextIndex >= userList.length && state.active.length === 0) break;

    if (cycle > 1_000) throw new Error("scheduler did not terminate");
  }

  return { state, started, cycles: cycle };
};

describe("planCycle", () => {
  it("starts up to the limit and treats an unknown status as still running", () => {
    const planned = planCycle(
      initialSchedulerState,
      ["a", "b", "c", "d"],
      new Map(),
      2,
    );

    expect(planned.starts).toEqual(["a", "b"]);
    expect(planned.state.active).toEqual(["a", "b"]);
    expect(planned.state.nextIndex).toBe(2);
    expect(planned.complete).toBe(false);
  });

  it("frees a finished slot and starts the next user", () => {
    const first = planCycle(
      initialSchedulerState,
      ["a", "b", "c"],
      new Map(),
      2,
    );
    const second = planCycle(
      first.state,
      ["a", "b", "c"],
      new Map([
        ["a", { kind: "done", report: succeeded("a") }],
        ["b", { kind: "active" }],
      ]),
      2,
    );

    expect(second.starts).toEqual(["c"]);
    expect(second.state.active).toEqual(["b", "c"]);
    expect(second.state.results.map((result) => result.spotifyUserId)).toEqual([
      "a",
    ]);
  });

  it("reports the last cycle as complete once nobody is active", () => {
    const planned = planCycle(
      { nextIndex: 1, active: ["a"], results: [] },
      ["a"],
      new Map([["a", { kind: "done", report: succeeded("a") }]]),
      8,
    );

    expect(planned.complete).toBe(true);
  });

  it("turns unusable workflow output into a failure", () => {
    const planned = planCycle(
      { nextIndex: 1, active: ["a"], results: [] },
      ["a"],
      new Map([["a", { kind: "done", report: { nonsense: true } }]]),
      8,
    );

    expect(planned.state.results[0]).toMatchObject({
      spotifyUserId: "a",
      status: "failed",
      error: "The user workflow returned no usable report.",
    });
  });
});

describe("the coordinator's scheduler loop", () => {
  it("keeps exactly eight users running and starts everyone once", () => {
    const { state, started } = simulate(
      users(40),
      (spotifyUserId) => (Number(spotifyUserId.split("-")[1]) % 5) + 1,
    );

    expect(started).toEqual(users(40));
    expect(state.results).toHaveLength(40);
    expect(state.results.every((result) => result.status === "succeeded")).toBe(
      true,
    );
  });

  it("never exceeds the limit with one very slow user", () => {
    const { started } = simulate(users(20), (spotifyUserId) =>
      spotifyUserId === "user-0" ? 100 : 1,
    );

    expect(started[0]).toBe("user-0");
    expect(started).toHaveLength(20);
  });

  it("records a user that cannot be started and keeps going", () => {
    const { state, started } = simulate(users(5), () => 1, {
      reject: new Set(["user-2"]),
    });

    expect(started).toContain("user-2");
    expect(started).toHaveLength(5);
    expect(
      state.results.find((result) => result.spotifyUserId === "user-2"),
    ).toMatchObject({ status: "failed", error: "could not start" });
    expect(state.results).toHaveLength(5);
  });
});

describe("applyStartFailures", () => {
  it("does nothing when every start succeeded", () => {
    const state: SchedulerState = {
      nextIndex: 2,
      active: ["a", "b"],
      results: [],
    };

    expect(applyStartFailures(state, new Map())).toBe(state);
  });
});

describe("migrationJobId", () => {
  it("derives a stable id from the run and the user", () => {
    expect(migrationJobId("run", "user-a")).toBe("migrate-run-user-a");
    expect(migrationJobId("run", "user-a")).toBe(
      migrationJobId("run", "user-a"),
    );
    expect(migrationJobId("run", "user-b")).not.toBe(
      migrationJobId("run", "user-a"),
    );
  });

  it("makes Spotify ids with other characters valid instance ids", () => {
    const id = migrationJobId("run", "carmen.l.j");

    expect(id).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]*$/);
    expect(id).not.toBe(migrationJobId("run", "carmen_l_j"));
    expect(migrationJobId("run", "carmen.l.j")).toBe(id);
  });
});
