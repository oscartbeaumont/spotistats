import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { JobEvent, JobJson, JobSnapshot } from "~/api/jobs";
import { applyJobEvent, initialJobSnapshot } from "~/lib/jobs";

import { Jobs as JobsStore } from "../db/jobs";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { JobHubs, type JobHubStub } from "./hub";
import { Jobs, JobsLive, type JobsService } from "./jobs";
import {
  JobWorkflowFailed,
  JobWorkflows,
  type JobWorkflowsShape,
} from "./workflows";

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

interface RecordedCall {
  readonly kind: string;
  readonly instanceId: string;
  readonly params?: JobJson;
}

interface WorkflowDouble {
  readonly shape: JobWorkflowsShape;
  readonly starts: RecordedCall[];
  readonly terminated: { readonly kind: string; readonly instanceId: string }[];
}

const workflowDouble = (
  options: { readonly startFails?: boolean; readonly terminateFails?: boolean } = {},
): WorkflowDouble => {
  const starts: RecordedCall[] = [];
  const terminated: { kind: string; instanceId: string }[] = [];

  return {
    starts,
    terminated,
    shape: {
      start: (kind, instanceId, params) => {
        starts.push({ kind, instanceId, params });

        return options.startFails
          ? Effect.fail(
              new JobWorkflowFailed({ message: "the workflow binding refused" }),
            )
          : Effect.void;
      },
      terminate: (kind, instanceId) => {
        terminated.push({ kind, instanceId });

        return options.terminateFails
          ? Effect.fail(new JobWorkflowFailed({ message: "already finished" }))
          : Effect.void;
      },
    },
  };
};

const hubDouble = (options: {
  readonly snapshot?: () => Promise<JobSnapshot>;
  readonly published?: JobEvent[];
} = {}): JobHubStub => ({
  publish: async (event) => {
    options.published?.push(event);

    return {
      kind: "published",
      snapshot: await (options.snapshot?.() ?? Promise.resolve(initialJobSnapshot(0))),
      syncError: null,
    };
  },
  snapshot: options.snapshot ?? (async () => initialJobSnapshot(0)),
  putItemRows: async () => ({ inserted: 0 }),
  delete: async () => {},
  items: async () => ({ items: [], nextCursor: null, total: 0 }),
  fetch: async () => new Response(null, { status: 101 }),
});

interface Doubles {
  readonly hub: JobHubStub;
  readonly workflows: WorkflowDouble;
}

const run = <A, E>(
  doubles: Doubles,
  program: (jobs: JobsService) => Effect.Effect<A, E>,
  now: () => number = () => 1_000,
): Promise<A> =>
  test.run((sql) => {
    const services = JobsLive({ now }).pipe(
      Layer.provide(Layer.succeed(JobHubs, { forJob: () => doubles.hub })),
      Layer.provide(Layer.succeed(JobWorkflows, doubles.workflows.shape)),
      Layer.provide(Layer.succeed(SqlClient, sql)),
    );

    return Effect.gen(function* () {
      return yield* program(yield* Jobs);
    }).pipe(Effect.provide(services));
  });

const create = (jobs: JobsService, overrides: { kind?: "transfer"; accountId?: string } = {}) =>
  jobs.create({
    accountId: overrides.accountId ?? "account-1",
    kind: overrides.kind ?? "transfer",
    params: { source: "spotify" },
  });

/** Creates a merge job with a fixed id, for the idempotent-create case. */
const withId = (jobs: JobsService) =>
  jobs.create({
    accountId: "account-1",
    kind: "merge",
    params: { survivorAccountId: "account-1", mergedAccountId: "account-2" },
    id: "merge-fixed-id",
  });

const setProgress = (id: string, snapshot: JobSnapshot) =>
  test.run((sql) =>
    Effect.gen(function* () {
      const store = yield* JobsStore;
      yield* store.setProgress(id, JSON.stringify(snapshot), 2_000);
    }).pipe(
      Effect.provide(
        JobsStore.layer.pipe(Layer.provide(Layer.succeed(SqlClient, sql))),
      ),
    ),
  );

describe("creating a job", () => {
  it("stores a queued job and starts its workflow with the job id", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const job = await run(doubles, (jobs) => create(jobs));

    expect(job.status).toBe("queued");
    expect(job.accountId).toBe("account-1");
    expect(job.paramsJson).toBe('{"source":"spotify"}');
    expect(job.workflowInstanceId).toBe(job.id);
    expect(doubles.workflows.starts).toEqual([
      { kind: "transfer", instanceId: job.id, params: { source: "spotify" } },
    ]);
  });

  it("refuses a third active job for the same account", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const outcome = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        yield* create(jobs);
        yield* create(jobs);

        return yield* create(jobs).pipe(
          Effect.match({
            onFailure: (error) => error,
            onSuccess: () => null,
          }),
        );
      }),
    );

    expect(outcome?._tag).toBe("TooManyActiveJobs");
    expect(outcome?._tag === "TooManyActiveJobs" ? outcome.limit : 0).toBe(2);
  });

  it("gives the last free slot to exactly one of two concurrent creates", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const outcomes = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        yield* create(jobs);

        const attempt = () =>
          create(jobs).pipe(
            Effect.match({
              onFailure: (error) => error,
              onSuccess: () => null,
            }),
          );

        return yield* Effect.all([attempt(), attempt()], { concurrency: 2 });
      }),
    );

    expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome?._tag === "TooManyActiveJobs"),
    ).toHaveLength(1);

    const active = await test.run((sql) =>
      Effect.gen(function* () {
        const store = yield* JobsStore;

        return yield* store.activeCount("account-1");
      }).pipe(
        Effect.provide(
          JobsStore.layer.pipe(Layer.provide(Layer.succeed(SqlClient, sql))),
        ),
      ),
    );

    expect(active).toBe(2);
  });

  it("returns the existing job for a caller-supplied id", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const [first, second] = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const first = yield* withId(jobs);

        return [first, yield* withId(jobs)] as const;
      }),
    );

    expect(second.id).toBe(first.id);
    expect(doubles.workflows.starts).toHaveLength(1);
  });

  it("does not count another account's jobs against the limit", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const third = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        yield* create(jobs);
        yield* create(jobs);
        yield* create(jobs, { accountId: "account-2" });

        return yield* create(jobs, { accountId: "account-2" });
      }),
    );

    expect(third.accountId).toBe("account-2");
  });

  it("records a failed job when the workflow cannot start", async () => {
    const doubles = {
      hub: hubDouble(),
      workflows: workflowDouble({ startFails: true }),
    };

    const job = await run(doubles, (jobs) => create(jobs));

    expect(job.status).toBe("failed");
    expect(job.error).toBe("the workflow binding refused");
    expect(job.finishedAt).toBe(1_000);
  });
});

describe("reading a job", () => {
  it("returns the hub's snapshot, so a reconnect sees the latest state", async () => {
    const progress = applyJobEvent(
      initialJobSnapshot(200),
      { type: "progress", done: 4, total: 8 },
      200,
    );
    const doubles = {
      hub: hubDouble({ snapshot: async () => progress }),
      workflows: workflowDouble(),
    };

    const detail = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);

        return yield* jobs.detail(job.id);
      }),
    );

    expect(detail?.snapshot).toEqual(progress);
  });

  it("falls back to the row's mirror when the hub is unreachable", async () => {
    const progress = applyJobEvent(
      initialJobSnapshot(2_000),
      { type: "phase", phase: "writing" },
      2_000,
    );
    const doubles = {
      hub: hubDouble({
        snapshot: async () => {
          throw new Error("hub down");
        },
      }),
      workflows: workflowDouble(),
    };

    const detail = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);
        yield* Effect.promise(() => setProgress(job.id, progress));

        return yield* jobs.detail(job.id);
      }),
    );

    expect(detail?.snapshot).toEqual(progress);
  });

  it("scopes a lookup to its account", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const [own, other, otherDetail] = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);

        return yield* Effect.all([
          jobs.owned("account-1", job.id),
          jobs.owned("account-2", job.id),
          jobs.detailFor("account-2", job.id),
        ]);
      }),
    );

    expect(own?.id).toBeDefined();
    expect(other).toBeNull();
    expect(otherDetail).toBeNull();
  });

  it("marks a finished job's result seen", async () => {
    const doubles = { hub: hubDouble(), workflows: workflowDouble() };

    const [marked, job] = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);
        const marked = yield* jobs.markSeen(job.id);

        return [marked, yield* jobs.get(job.id)] as const;
      }),
    );

    expect(marked).toBe(true);
    expect(job?.resultSeen).toBe(true);
  });
});

describe("cancelling a job", () => {
  it("marks cancelled, publishes the reason and stops the workflow", async () => {
    const published: JobEvent[] = [];
    const doubles = {
      hub: hubDouble({ published }),
      workflows: workflowDouble(),
    };

    const cancelled = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);

        return yield* jobs.cancel(job);
      }),
    );

    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.finishedAt).toBe(1_000);
    expect(published).toEqual([
      { type: "failed", error: "cancelled", reason: "cancelled" },
    ]);
    expect(doubles.workflows.terminated).toEqual([
      { kind: "transfer", instanceId: cancelled.id },
    ]);
  });

  it("is a no-op for an already finished job", async () => {
    const published: JobEvent[] = [];
    const doubles = {
      hub: hubDouble({ published }),
      workflows: workflowDouble(),
    };

    const [first, second] = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);
        const first = yield* jobs.cancel(job);

        return [first, yield* jobs.cancel(first)] as const;
      }),
    );

    expect(second).toEqual(first);
    expect(published).toHaveLength(1);
  });

  it("still records the cancel when the workflow is already gone", async () => {
    const doubles = {
      hub: hubDouble(),
      workflows: workflowDouble({ terminateFails: true }),
    };

    const cancelled = await run(doubles, (jobs) =>
      Effect.gen(function* () {
        const job = yield* create(jobs);

        return yield* jobs.cancel(job);
      }),
    );

    expect(cancelled.status).toBe("cancelled");
  });
});
