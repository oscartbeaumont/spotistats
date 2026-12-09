import { Effect, Layer } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UpstreamError } from "../api";
import { SyncConsumer, type SyncConsumerShape, type SyncOutcome } from "./sync/consumer";
import {
  DailyMaintenance,
  type DailyMaintenanceShape,
  type DailyReport,
} from "./sync/daily";
import { SyncScheduler, type SyncSchedulerShape } from "./sync/scheduler";
import { createWorker, dailyMaintenanceCron } from "./worker";

const report: DailyReport = {
  paused: 0,
  flagged: 0,
  usernamesReleased: 0,
  jobsRemoved: 0,
  hubsRemoved: 0,
  sessionsRemoved: 0,
  oauthStatesRemoved: 0,
};

const skipped: SyncOutcome = { _tag: "skipped", reason: "missing" };

const sync = vi.fn((_identityId: string): Effect.Effect<SyncOutcome, UpstreamError> =>
  Effect.succeed(skipped),
);

/** `enqueueDue` and `run` are lazy Effects, so their runs are counted. */
let enqueues = 0;
let sweeps = 0;

const consumer: SyncConsumerShape = { sync };
const scheduler: SyncSchedulerShape = {
  enqueueDue: Effect.sync(() => {
    enqueues += 1;
    return 0;
  }),
};
const daily: DailyMaintenanceShape = {
  run: Effect.sync(() => {
    sweeps += 1;
    return report;
  }),
};

/** A worker whose `MAINTENANCE_MODE` var reads `mode`. */
const workerWithMaintenance = (mode: string) =>
  createWorker({
    services: Layer.mergeAll(
      Layer.succeed(SyncConsumer, consumer),
      Layer.succeed(SyncScheduler, scheduler),
      Layer.succeed(DailyMaintenance, daily),
    ),
    handleRequest: async () => new Response(null, { status: 204 }),
    maintenanceMode: () => mode,
  });

/** One cron trigger; `scheduled` receives one per configured schedule. */
const cron = (schedule: string): ScheduledController => ({
  cron: schedule,
  scheduledTime: 0,
  noRetry: () => {},
});

const worker = workerWithMaintenance("off");

beforeEach(() => {
  sync.mockReset();
  sync.mockReturnValue(Effect.succeed(skipped));
  enqueues = 0;
  sweeps = 0;
});

afterEach(() => vi.restoreAllMocks());

/** One queue message, with the retry hook the worker reports through. */
const message = (body: unknown): Message => ({
  id: JSON.stringify(body),
  timestamp: new Date(0),
  body,
  attempts: 1,
  retry: vi.fn(),
  ack: vi.fn(),
});

const identityMessage = (identityId: string) => message({ identityId });

const batchOf = (...messages: readonly Message[]): MessageBatch => ({
  messages,
  queue: "spotistats",
  metadata: {
    metrics: { backlogCount: messages.length, backlogBytes: 0 },
  },
  retryAll: vi.fn(),
  ackAll: vi.fn(),
});

it("syncs each queued identity", async () => {
  const first = identityMessage("identity-1");
  const second = identityMessage("identity-2");

  await worker.queue(batchOf(first, second));

  expect(sync).toHaveBeenCalledWith("identity-1");
  expect(sync).toHaveBeenCalledWith("identity-2");
  expect(first.retry).not.toHaveBeenCalled();
  expect(second.retry).not.toHaveBeenCalled();
});

it("acknowledges a body it cannot read instead of retrying it forever", async () => {
  const legacy = message({ spotifyUserId: "old" });

  await worker.queue(batchOf(legacy));

  expect(sync).not.toHaveBeenCalled();
  expect(legacy.retry).not.toHaveBeenCalled();
});

it("retries only the message whose outcome could not be recorded", async () => {
  const error = new UpstreamError({
    service: "database",
    message: "D1 unavailable",
    status: null,
  });
  sync.mockImplementation((id: string) =>
    id === "failed" ? Effect.fail(error) : Effect.succeed(skipped),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});

  const failed = identityMessage("failed");
  const successful = identityMessage("successful");

  await worker.queue(batchOf(failed, successful));

  expect(failed.retry).toHaveBeenCalledOnce();
  expect(successful.retry).not.toHaveBeenCalled();
  expect(sync).toHaveBeenCalledWith("successful");
});

it("leaves a recorded failure to the consumer's retry schedule", async () => {
  // The consumer returns a failed outcome after writing the new
  // `next_sync_after`; retrying the queue message would duplicate that work.
  sync.mockReturnValue(
    Effect.succeed({ _tag: "failed", permanent: false, retryAt: 12_345 }),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});

  const queued = identityMessage("retrying");

  await worker.queue(batchOf(queued));

  expect(queued.retry).not.toHaveBeenCalled();
  expect(sync).toHaveBeenCalledWith("retrying");
});

it("runs the sync fan-out on the quarter-hour cron", async () => {
  await worker.scheduled(cron("*/15 * * * *"));

  expect(enqueues).toBe(1);
  expect(sweeps).toBe(0);
});

it("runs the nightly sweep on the daily cron only", async () => {
  await worker.scheduled(cron(dailyMaintenanceCron));

  expect(sweeps).toBe(1);
  expect(enqueues).toBe(0);
});

it("does no cron work while the site is held", async () => {
  // Enqueueing during a cutover would start syncs against a database that is
  // being exported, so the cron has to sit the window out.
  await workerWithMaintenance("on").scheduled(cron("*/15 * * * *"));
  await workerWithMaintenance("on").scheduled(cron(dailyMaintenanceCron));

  expect(enqueues).toBe(0);
  expect(sweeps).toBe(0);
});

it("hands queue messages back instead of syncing while the site is held", async () => {
  // Returning without retrying would acknowledge the message and lose the
  // sync, so every message has to be reported for a later attempt.
  const held = identityMessage("held");

  await workerWithMaintenance("on").queue(batchOf(held));

  expect(held.retry).toHaveBeenCalledOnce();
  expect(held.ack).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
});

it("drains the queue as usual while the site is up", async () => {
  // A switch that only held the queue and not the cron (or the reverse) would
  // leave the sync loop half-running, so the off case is pinned too.
  const queued = identityMessage("drained");

  await worker.queue(batchOf(queued));

  expect(sync).toHaveBeenCalledWith("drained");
  expect(queued.retry).not.toHaveBeenCalled();
});
