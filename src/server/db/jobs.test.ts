import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Jobs, type JobsService } from "./jobs";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'UTC', 0, 0, 0), ('account-2', 'Someone', 'UTC', 0, 0, 0)",
    )
    .run();
});

afterEach(() => test.close());

const withJobs = withService(Jobs, Jobs.layer);

const run = <A, E>(program: (jobs: JobsService) => Effect.Effect<A, E>) =>
  withJobs(test, program);

/** Creates a job the test expects to exist; the cap is exercised separately. */
const createJob = (
  jobs: JobsService,
  input: Parameters<JobsService["create"]>[0],
  now: number,
) =>
  jobs.create(input, now).pipe(
    Effect.map((job) => {
      if (job === null) {
        throw new Error("the test expected the job cap to allow this job");
      }

      return job;
    }),
  );

const newTransfer = (accountId = "account-1") => ({
  accountId,
  kind: "transfer" as const,
  paramsJson: '{"source":"spotify"}',
  now: 1_000,
});

describe("Jobs", () => {
  it("creates a queued job", async () => {
    const job = await run((jobs) => {
      const input = newTransfer();

      return createJob(jobs, input, input.now);
    });

    expect(job).toEqual({
      id: job.id,
      accountId: "account-1",
      kind: "transfer",
      status: "queued",
      paramsJson: '{"source":"spotify"}',
      progressJson: null,
      resultJson: null,
      error: null,
      workflowInstanceId: null,
      resultSeen: false,
      createdAt: 1_000,
      updatedAt: 1_000,
      finishedAt: null,
    });
    expect(job.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("reads a job and misses unknown ids", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 1_000));

    const [found, missing] = await run((jobs) =>
      Effect.all([jobs.byId(job.id), jobs.byId("nope")]),
    );

    expect(found).toEqual(job);
    expect(missing).toBeNull();
  });

  it("lists one account's jobs newest first", async () => {
    await run((jobs) =>
      Effect.gen(function* () {
        yield* createJob(jobs, newTransfer(), 1_000);
        yield* createJob(jobs, { ...newTransfer(), kind: "backup" }, 2_000);
        yield* createJob(jobs, newTransfer("account-2"), 3_000);
      }),
    );

    const listed = await run((jobs) => jobs.listByAccount("account-1", 10));
    const limited = await run((jobs) => jobs.listByAccount("account-1", 1));

    expect(listed.map((job) => job.kind)).toEqual(["backup", "transfer"]);
    expect(limited.map((job) => job.kind)).toEqual(["backup"]);
  });

  it("keeps admin-only migration jobs out of the account's list and counters", async () => {
    const migration = await run((jobs) =>
      Effect.gen(function* () {
        const migration = yield* createJob(
          jobs,
          {
            ...newTransfer(),
            id: "migrate-run-user-a",
            kind: "migrate",
          },
          0,
        );

        yield* jobs.setStatus(migration.id, "running", 0);
        yield* createJob(jobs, newTransfer(), 1);

        return migration;
      }),
    );

    expect(migration.id).toBe("migrate-run-user-a");

    const [listed, active] = await run((jobs) =>
      Effect.all([
        jobs.listByAccount("account-1", 10),
        jobs.activeCount("account-1"),
      ]),
    );

    expect(listed.map((job) => job.kind)).toEqual(["transfer"]);
    expect(active).toBe(1);

    await run((jobs) =>
      jobs.finish(
        migration.id,
        { status: "succeeded", resultJson: "{}", error: null },
        2_000,
      ),
    );

    expect(await run((jobs) => jobs.unseenCount("account-1"))).toBe(0);
  });

  it("creates an admin migration job even when the account is at its cap", async () => {
    const migration = await run((jobs) =>
      Effect.gen(function* () {
        yield* createJob(jobs, newTransfer(), 0);
        yield* createJob(jobs, newTransfer(), 0);

        return yield* createJob(
          jobs,
          {
            ...newTransfer(),
            id: "migrate-at-cap",
            kind: "migrate",
          },
          0,
        );
      }),
    );

    expect(migration.kind).toBe("migrate");
    expect(migration.id).toBe("migrate-at-cap");

    const active = await run((jobs) => jobs.activeCount("account-1"));

    expect(active).toBe(2);
  });

  it("counts only the active jobs toward the two-job limit", async () => {
    // The INSERT itself enforces the cap, so this test seeds the rows directly
    // to cover every active status at once.
    const statuses = [
      "queued",
      "running",
      "needs_review",
      "writing",
      "waiting_quota",
      "succeeded",
      "failed",
      "cancelled",
    ] as const;
    const insert = test.database.prepare(
      "INSERT INTO jobs (id, account_id, kind, status, params_json, result_seen, created_at, updated_at, finished_at) VALUES (?, 'account-1', 'transfer', ?, '{}', 0, 0, 0, ?)",
    );

    for (const [index, status] of statuses.entries()) {
      insert.run(
        `job-${index}`,
        status,
        index >= 5 ? 0 : null,
      );
    }

    const [active, other] = await run((jobs) =>
      Effect.all([
        jobs.activeCount("account-1"),
        jobs.activeCount("account-2"),
      ]),
    );

    expect(active).toBe(5);
    expect(other).toBe(0);
  });

  it("counts the unseen finished jobs for the badge", async () => {
    const job = await run((jobs) =>
      Effect.gen(function* () {
        const job = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          job.id,
          { status: "succeeded", resultJson: "{}", error: null },
          1_000,
        );

        return job;
      }),
    );

    const before = await run((jobs) => jobs.unseenCount("account-1"));
    const marked = await run((jobs) => jobs.markResultSeen(job.id, 2_000));
    const after = await run((jobs) => jobs.unseenCount("account-1"));
    const stored = await run((jobs) => jobs.byId(job.id));

    expect(before).toBe(1);
    expect(marked).toBe(true);
    expect(after).toBe(0);
    expect(stored?.resultSeen).toBe(true);
  });

  it("records progress and the workflow instance", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 0));

    const [progress, instance, missing] = await run((jobs) =>
      Effect.all([
        jobs.setProgress(job.id, '{"done":1,"total":2}', 1_000),
        jobs.setWorkflowInstanceId(job.id, "instance-1", 1_000),
        jobs.setWorkflowInstanceId("nope", "instance-2", 1_000),
      ]),
    );

    const stored = await run((jobs) => jobs.byId(job.id));

    expect([progress, instance, missing]).toEqual([true, true, false]);
    expect(stored?.progressJson).toBe('{"done":1,"total":2}');
    expect(stored?.workflowInstanceId).toBe("instance-1");
  });

  it("refuses to reopen or repoint a finished job", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 0));

    const [status, progress] = await run((jobs) =>
      Effect.gen(function* () {
        yield* jobs.finish(
          job.id,
          { status: "cancelled", resultJson: null, error: null },
          1_000,
        );

        return yield* Effect.all([
          jobs.setStatus(job.id, "running", 2_000),
          jobs.setProgress(job.id, '{"done":1,"total":2}', 2_000),
        ]);
      }),
    );

    const stored = await run((jobs) => jobs.byId(job.id));

    expect([status, progress]).toEqual([false, false]);
    expect(stored?.status).toBe("cancelled");
    expect(stored?.progressJson).toBeNull();
    expect(stored?.updatedAt).toBe(1_000);
  });

  it("returns the ids it deleted so the sweep clears exactly those hubs", async () => {
    const ids = await run((jobs) =>
      Effect.gen(function* () {
        const first = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          first.id,
          { status: "succeeded", resultJson: null, error: null },
          1_000,
        );

        const second = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          second.id,
          { status: "failed", resultJson: null, error: "boom" },
          2_000,
        );

        return [first.id, second.id];
      }),
    );

    const removed = await run((jobs) => jobs.removeFinishedBefore(3_000));

    expect(removed).toEqual(ids);
  });

  it("finishes a job with its result", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 0));

    const finished = await run((jobs) =>
      jobs.finish(
        job.id,
        { status: "succeeded", resultJson: '{"written":12}', error: null },
        5_000,
      ),
    );

    const stored = await run((jobs) => jobs.byId(job.id));

    expect(finished).toBe(true);
    expect(stored?.status).toBe("succeeded");
    expect(stored?.resultJson).toBe('{"written":12}');
    expect(stored?.error).toBeNull();
    expect(stored?.finishedAt).toBe(5_000);
    expect(stored?.updatedAt).toBe(5_000);
  });

  it("finishes a job with an error", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 0));

    await run((jobs) =>
      jobs.finish(
        job.id,
        { status: "failed", resultJson: null, error: "Spotify said 502" },
        5_000,
      ),
    );

    const stored = await run((jobs) => jobs.byId(job.id));

    expect(stored?.status).toBe("failed");
    expect(stored?.error).toBe("Spotify said 502");
    expect(stored?.resultJson).toBeNull();
  });

  it("keeps the first terminal outcome and allows a replay", async () => {
    const job = await run((jobs) => createJob(jobs, newTransfer(), 0));

    const [first, conflicting, replay] = await run((jobs) =>
      Effect.all([
        jobs.finish(
          job.id,
          { status: "cancelled", resultJson: null, error: null },
          1_000,
        ),
        jobs.finish(
          job.id,
          { status: "succeeded", resultJson: '{"written":1}', error: null },
          2_000,
        ),
        jobs.finish(
          job.id,
          { status: "cancelled", resultJson: null, error: null },
          3_000,
        ),
      ]),
    );

    const stored = await run((jobs) => jobs.byId(job.id));

    expect([first, conflicting, replay]).toEqual([true, false, true]);
    expect(stored?.status).toBe("cancelled");
    expect(stored?.resultJson).toBeNull();
  });

  it("lists the ids the cleanup will remove before deleting them", async () => {
    const created = await run((jobs) =>
      Effect.gen(function* () {
        // The two-active-jobs cap means each job has to finish before the
        // next one can be created.
        const old = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          old.id,
          { status: "succeeded", resultJson: null, error: null },
          1_000,
        );

        const recent = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          recent.id,
          { status: "failed", resultJson: null, error: "nope" },
          9_000,
        );

        const unfinished = yield* createJob(jobs, newTransfer(), 0);

        return { old: old.id, recent: recent.id, unfinished: unfinished.id };
      }),
    );

    const before = await run((jobs) => jobs.finishedBefore(5_000));

    expect(before).toEqual([created.old]);
  });

  it("cleans up only the finished jobs older than the cutoff", async () => {
    await run((jobs) =>
      Effect.gen(function* () {
        const old = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          old.id,
          { status: "succeeded", resultJson: null, error: null },
          1_000,
        );

        const recent = yield* createJob(jobs, newTransfer(), 0);

        yield* jobs.finish(
          recent.id,
          { status: "succeeded", resultJson: null, error: null },
          9_000,
        );

        yield* createJob(jobs, newTransfer(), 0);
      }),
    );

    const removed = await run((jobs) => jobs.removeFinishedBefore(5_000));
    const left = await run((jobs) => jobs.listByAccount("account-1", 10));

    expect(removed).toHaveLength(1);
    expect(left.map((job) => job.status)).toEqual(["queued", "succeeded"]);
  });
});
