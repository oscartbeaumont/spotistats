import { Effect, Layer } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UpstreamError } from "../api";
import { ProfileService } from "./profiles";
import { SpotifyAuthRejected, type SpotifyUnauthorized } from "./spotify";
import { Tracking } from "./tracking";
import { createWorker, dailyMaintenanceCron } from "./worker";

type SyncFailure = UpstreamError | SpotifyAuthRejected | SpotifyUnauthorized;

/** Counts runs of the one service member that is an Effect rather than a call. */
let disabledRuns = 0;
/** Counts runs of the daily username sweep. */
let sweeps = 0;

const service = {
  sync: vi.fn((_spotifyUserId: string): Effect.Effect<void, SyncFailure> => Effect.void),
  recordSyncFailure: vi.fn(
    (
      _spotifyUserId: string,
      _message: string,
      _retryAfterSeconds: number | null,
    ): Effect.Effect<void, UpstreamError> => Effect.void,
  ),
  requireReauth: vi.fn(
    (_spotifyUserId: string, _message: string): Effect.Effect<void, UpstreamError> =>
      Effect.void,
  ),
  // `Tracking.disableInactive` is a lazy Effect, not a method, so a spy would
  // change its shape: count the runs instead.
  disableInactive: Effect.sync(() => {
    disabledRuns += 1;
  }),
  enqueueDue: vi.fn(
    (_limit?: number): Effect.Effect<number, UpstreamError> => Effect.succeed(0),
  ),
};

const profiles = {
  releaseExpired: Effect.sync(() => {
    sweeps += 1;
    return 0;
  }),
};

/** A worker whose `MAINTENANCE_MODE` var reads `mode`. */
const workerWithMaintenance = (mode: string) =>
  createWorker({
    services: Layer.mergeAll(
      Layer.mock(Tracking, service),
      Layer.mock(ProfileService, profiles),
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
  service.sync.mockReset();
  service.recordSyncFailure.mockReset();
  service.requireReauth.mockReset();
  disabledRuns = 0;
  sweeps = 0;
  service.enqueueDue.mockClear();
  service.sync.mockReturnValue(Effect.void);
});

afterEach(() => vi.restoreAllMocks());

/** One queue message, with the retry hook the worker reports through. */
const message = (spotifyUserId: string): Message => ({
  id: spotifyUserId,
  timestamp: new Date(0),
  body: { spotifyUserId },
  attempts: 1,
  retry: vi.fn(),
  ack: vi.fn(),
});

const batchOf = (...messages: readonly Message[]): MessageBatch => ({
  messages,
  queue: "spotistats",
  metadata: {
    metrics: { backlogCount: messages.length, backlogBytes: 0 },
  },
  retryAll: vi.fn(),
  ackAll: vi.fn(),
});

const queue = (spotifyUserId: string) => {
  const queued = message(spotifyUserId);

  return worker.queue(batchOf(queued)).then(() => queued);
};

it("retries only the message whose failure cannot be persisted", async () => {
  const error = new UpstreamError({ service: "database", message: "D1 unavailable", status: null });
  service.sync.mockImplementation((id: string) => id === "failed" ? Effect.fail(error) : Effect.void);
  service.recordSyncFailure.mockReturnValue(Effect.fail(error));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = message("failed");
  const successful = message("successful");
  await worker.queue(batchOf(failed, successful));
  expect(failed.retry).toHaveBeenCalledOnce();
  expect(successful.retry).not.toHaveBeenCalled();
  expect(service.sync).toHaveBeenCalledWith("successful");
});

it("leaves a persisted transient failure to the cron retry schedule", async () => {
  service.sync.mockReturnValue(Effect.fail(new UpstreamError({ service: "spotify", message: "Unavailable", status: 503 })));
  service.recordSyncFailure.mockReturnValue(Effect.void);
  const queued = message("failed");
  await worker.queue(batchOf(queued));
  expect(queued.retry).not.toHaveBeenCalled();
  expect(service.recordSyncFailure).toHaveBeenCalledWith("failed", "spotify: Unavailable", null);
});

it("asks for a reconnect when Spotify expires the stored authorization", async () => {
  service.sync.mockReturnValue(
    Effect.fail(
      new SpotifyAuthRejected({
        message: 'Spotify token request failed: {"error":"invalid_grant"}',
        status: 400,
      }),
    ),
  );
  service.requireReauth.mockReturnValue(Effect.void);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const queued = await queue("expired");
  expect(service.requireReauth).toHaveBeenCalledWith(
    "expired",
    expect.stringContaining("six months"),
  );
  expect(service.recordSyncFailure).not.toHaveBeenCalled();
  expect(queued.retry).not.toHaveBeenCalled();
});

it("keeps retrying rejected requests instead of disabling the account", async () => {
  // A 400 from the recently-played API is a bad request, not a dead
  // authorization, so it must not cost the user a reconnect.
  service.sync.mockReturnValue(
    Effect.fail(
      new UpstreamError({
        service: "spotify",
        message: "Spotify API failed: 400 Invalid timestamp",
        status: 400,
      }),
    ),
  );
  service.recordSyncFailure.mockReturnValue(Effect.void);
  const queued = await queue("bad-request");
  expect(service.recordSyncFailure).toHaveBeenCalledWith(
    "bad-request",
    "spotify: Spotify API failed: 400 Invalid timestamp",
    null,
  );
  expect(service.requireReauth).not.toHaveBeenCalled();
  expect(queued.retry).not.toHaveBeenCalled();
});

it("keeps the account enabled when the app's own credentials are rejected", async () => {
  service.sync.mockReturnValue(
    Effect.fail(
      new SpotifyAuthRejected({
        message: 'Spotify token request failed: {"error":"invalid_client"}',
        status: 400,
      }),
    ),
  );
  service.recordSyncFailure.mockReturnValue(Effect.void);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await queue("misconfigured");
  expect(service.recordSyncFailure).toHaveBeenCalledWith(
    "misconfigured",
    'spotify: Spotify token request failed: {"error":"invalid_client"}',
    null,
  );
  expect(service.requireReauth).not.toHaveBeenCalled();
});

it("runs the sync cron while the site is up", async () => {
  await worker.scheduled(cron("*/15 * * * *"));
  expect(disabledRuns).toBe(1);
  expect(service.enqueueDue).toHaveBeenCalledWith(100);
  expect(sweeps).toBe(0);
});

it("runs the username sweep on the daily cron only", async () => {
  await worker.scheduled(cron(dailyMaintenanceCron));
  expect(sweeps).toBe(1);
  expect(disabledRuns).toBe(0);
  expect(service.enqueueDue).not.toHaveBeenCalled();
});

it("does no cron work while the site is held", async () => {
  // Enqueueing during a cutover would start syncs against a database that is
  // being exported, so the cron has to sit the window out.
  await workerWithMaintenance("on").scheduled(cron("*/15 * * * *"));
  await workerWithMaintenance("on").scheduled(cron(dailyMaintenanceCron));
  expect(disabledRuns).toBe(0);
  expect(sweeps).toBe(0);
  expect(service.enqueueDue).not.toHaveBeenCalled();
});

it("hands queue messages back instead of syncing while the site is held", async () => {
  // Returning without retrying would acknowledge the message and lose the
  // sync, so every message has to be reported for a later attempt.
  const held = message("held");
  await workerWithMaintenance("on").queue(batchOf(held));

  expect(held.retry).toHaveBeenCalledOnce();
  expect(held.ack).not.toHaveBeenCalled();
  expect(service.sync).not.toHaveBeenCalled();
});

it("drains the queue as usual while the site is up", async () => {
  // A switch that only held the queue and not the cron (or the reverse) would
  // leave the sync loop half-running, so the off case is pinned too.
  const queued = await queue("drained");
  expect(service.sync).toHaveBeenCalledWith("drained");
  expect(queued.retry).not.toHaveBeenCalled();
});