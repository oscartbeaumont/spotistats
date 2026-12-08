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

      return jobs.create(input, input.now);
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
    const job = await run((jobs) => jobs.create(newTransfer(), 1_000));

    const [found, missing] = await run((jobs) =>
      Effect.all([jobs.byId(job.id), jobs.byId("nope")]),
    );

    expect(found).toEqual(job);
    expect(missing).toBeNull();
  });

  it("lists one account's jobs newest first", async () => {
    await run((jobs) =>
      Effect.gen(function* () {
        yield* jobs.create(newTransfer(), 1_000);
        yield* jobs.create({ ...newTransfer(), kind: "backup" }, 2_000);
        yield* jobs.create(newTransfer("account-2"), 3_000);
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
        const migration = yield* jobs.create(
          {
            ...newTransfer(),
            id: "migrate-run-user-a",
            kind: "migrate",
          },
          0,
        );

        yield* jobs.setStatus(migration.id, "running", 0);
        yield* jobs.create(newTransfer(), 1);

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

  it("counts only the active jobs toward the two-job limit", async () => {
    const jobs = await run((jobs) =>
      Effect.gen(function* () {
        const queued = yield* jobs.create(newTransfer(), 0);
        const running = yield* jobs.create(newTransfer(), 0);
        const reviewing = yield* jobs.create(newTransfer(), 0);
        const writing = yield* jobs.create(newTransfer(), 0);
        const waiting = yield* jobs.create(newTransfer(), 0);
        const succeeded = yield* jobs.create(newTransfer(), 0);
        const failed = yield* jobs.create(newTransfer(), 0);
        const cancelled = yield* jobs.create(newTransfer(), 0);

        yield* jobs.setStatus(running.id, "running", 0);
        yield* jobs.setStatus(reviewing.id, "needs_review", 0);
        yield* jobs.setStatus(writing.id, "writing", 0);
        yield* jobs.setStatus(waiting.id, "waiting_quota", 0);
        yield* jobs.finish(
          succeeded.id,
          { status: "succeeded", resultJson: "{}", error: null },
          0,
        );
        yield* jobs.finish(
          failed.id,
          { status: "failed", resultJson: null, error: "boom" },
          0,
        );
        yield* jobs.finish(
          cancelled.id,
          { status: "cancelled", resultJson: null, error: null },
          0,
        );

        return queued;
      }),
    );

    const [active, other] = await run((jobs) =>
      Effect.all([
        jobs.activeCount("account-1"),
        jobs.activeCount("account-2"),
      ]),
    );

    expect(jobs.status).toBe("queued");
    expect(active).toBe(5);
    expect(other).toBe(0);
  });

  it("counts the unseen finished jobs for the badge", async () => {
    const job = await run((jobs) =>
      Effect.gen(function* () {
        const job = yield* jobs.create(newTransfer(), 0);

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
    const job = await run((jobs) => jobs.create(newTransfer(), 0));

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

  it("finishes a job with its result", async () => {
    const job = await run((jobs) => jobs.create(newTransfer(), 0));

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
    const job = await run((jobs) => jobs.create(newTransfer(), 0));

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
    const job = await run((jobs) => jobs.create(newTransfer(), 0));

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
        const old = yield* jobs.create(newTransfer(), 0);
        const recent = yield* jobs.create(newTransfer(), 0);
        const unfinished = yield* jobs.create(newTransfer(), 0);

        yield* jobs.finish(
          old.id,
          { status: "succeeded", resultJson: null, error: null },
          1_000,
        );
        yield* jobs.finish(
          recent.id,
          { status: "failed", resultJson: null, error: "nope" },
          9_000,
        );

        return { old: old.id, recent: recent.id, unfinished: unfinished.id };
      }),
    );

    const before = await run((jobs) => jobs.finishedBefore(5_000));

    expect(before).toEqual([created.old]);
  });

  it("cleans up only the finished jobs older than the cutoff", async () => {
    await run((jobs) =>
      Effect.gen(function* () {
        const old = yield* jobs.create(newTransfer(), 0);
        const recent = yield* jobs.create(newTransfer(), 0);
        yield* jobs.create(newTransfer(), 0);

        yield* jobs.finish(
          old.id,
          { status: "succeeded", resultJson: null, error: null },
          1_000,
        );
        yield* jobs.finish(
          recent.id,
          { status: "succeeded", resultJson: null, error: null },
          9_000,
        );
      }),
    );

    const removed = await run((jobs) => jobs.removeFinishedBefore(5_000));
    const left = await run((jobs) => jobs.listByAccount("account-1", 10));

    expect(removed).toBe(1);
    expect(left.map((job) => job.status)).toEqual(["queued", "succeeded"]);
  });
});
