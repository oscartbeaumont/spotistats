import type { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase, withService } from "../db/testDatabase";
import { LegacyMigrations, type LegacyMigrationsService } from "./runs";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withRuns = withService(LegacyMigrations, LegacyMigrations.layer);

const run = <A, E>(
  program: (runs: LegacyMigrationsService) => Effect.Effect<A, E>,
) => withRuns(test, program);

describe("LegacyMigrations", () => {
  it("creates a running row and reads it back", async () => {
    const created = await run((runs) => runs.create("run-1", 1_000));

    expect(created).toEqual({
      id: "run-1",
      status: "running",
      usersTotal: 0,
      usersDone: 0,
      usersFailed: 0,
      reportJson: null,
      error: null,
      createdAt: 1_000,
      updatedAt: 1_000,
      finishedAt: null,
    });
    expect(await run((runs) => runs.byId("run-1"))).toEqual(created);
    expect(await run((runs) => runs.byId("missing"))).toBeNull();
  });

  it("stores the total, progress and the final report", async () => {
    await run((runs) => runs.create("run-1", 1_000));

    await run((runs) => runs.setTotal("run-1", 450, 1_100));
    await run((runs) =>
      runs.setProgress(
        "run-1",
        {
          usersTotal: 450,
          usersDone: 120,
          usersFailed: 2,
          reportJson: '{"users":[]}',
        },
        1_200,
      ),
    );
    await run((runs) =>
      runs.finish(
        "run-1",
        {
          status: "failed",
          reportJson: '{"users":[]}',
          error: "2 users failed",
        },
        1_300,
      ),
    );

    expect(await run((runs) => runs.byId("run-1"))).toEqual({
      id: "run-1",
      status: "failed",
      usersTotal: 450,
      usersDone: 120,
      usersFailed: 2,
      reportJson: '{"users":[]}',
      error: "2 users failed",
      createdAt: 1_000,
      updatedAt: 1_300,
      finishedAt: 1_300,
    });
  });

  it("keeps the first terminal outcome", async () => {
    await run((runs) => runs.create("run-1", 1_000));
    await run((runs) =>
      runs.finish(
        "run-1",
        { status: "succeeded", reportJson: "{}", error: null },
        1_100,
      ),
    );

    const replay = await run((runs) =>
      runs.finish(
        "run-1",
        { status: "failed", reportJson: "{}", error: "late" },
        1_200,
      ),
    );

    expect(replay).toBe(false);
    expect((await run((runs) => runs.byId("run-1")))?.status).toBe("succeeded");
  });
});
