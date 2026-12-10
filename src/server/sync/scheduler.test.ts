import { Effect, Layer, Option, Stream } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Accounts } from "../db/accounts";
import { Identities, type HistorySync, type IdentityStatus } from "../db/identities";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import type { FlagsSource } from "../flags";
import type { MusicService } from "../services/MusicService";
import { fakeService } from "../services/testDoubles";
import {
  decodeSyncMessage,
  SyncScheduler,
  type SyncMessage,
  syncDelaySeconds,
  syncQueueBatchSize,
  syncSpreadSeconds,
} from "./scheduler";

/**
 * The fan-out tests run the real repositories on an in-memory D1, because the
 * acceptance rule ("a disabled service's identities are skipped and not
 * modified") is about rows, not about calls: only the row can prove it.
 */

const T0 = 1_760_000_000_000;
/** Seeded rows are older than the run, so an untouched row is visible. */
const SEEDED_AT = T0 - 100_000;

const historyService = (id: "spotify" | "lastfm" | "apple-music"): MusicService =>
  fakeService(id, {
    history: Option.some({
      precision: "exact",
      fetchSince: () => Stream.empty,
    }),
  });

const harness = (options: {
  readonly flags?: FlagsSource;
  readonly services?: readonly MusicService[];
} = {}) => {
  const sendBatch = vi.fn(
    async (_messages: ReadonlyArray<{ body: SyncMessage }>) => undefined,
  );
  const database: TestDatabase = createTestDatabase();

  const layer = SyncScheduler.layer({
    source: options.flags ?? {},
    services: options.services ?? [historyService("spotify")],
    queue: { sendBatch },
    now: () => T0,
  }).pipe(Layer.provideMerge(Layer.mergeAll(Identities.layer, Accounts.layer)));

  const run = <A, E>(
    program: Effect.Effect<
      A,
      E,
      Identities | Accounts | SyncScheduler
    >,
  ) =>
    database.run((sql) =>
      program.pipe(Effect.provide(layer), Effect.provideService(SqlClient, sql)),
    );

  return { database, sendBatch, run };
};

interface Seed {
  readonly service?: string;
  readonly historySync?: HistorySync;
  readonly status?: IdentityStatus;
  readonly nextSyncAfter?: number;
  /** When the account last visited; old values are what the pause looks at. */
  readonly lastSeenAt?: number;
  readonly externalUserId?: string;
}

/** One account with one connection, written through the real repositories. */
const seed = (options: Seed = {}) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const identities = yield* Identities;

    const account = yield* accounts.create(
      { displayName: "Listener" },
      options.lastSeenAt ?? SEEDED_AT,
    );
    const linked = yield* identities.link(
      {
        accountId: account.id,
        service: options.service ?? "spotify",
        externalUserId: options.externalUserId ?? `ext-${Math.random()}`,
      },
      SEEDED_AT,
    );

    yield* identities.setHistorySync(
      linked.identity.id,
      options.historySync ?? "on",
      SEEDED_AT,
      SEEDED_AT,
    );

    if (options.status !== undefined) {
      yield* identities.setStatus(
        linked.identity.id,
        options.status,
        null,
        SEEDED_AT,
      );
    }

    if (options.nextSyncAfter !== undefined) {
      yield* identities.recordSyncSuccess(
        linked.identity.id,
        { cursor: null, nextSyncAfter: options.nextSyncAfter },
        SEEDED_AT,
      );
    }

    return { account, identity: linked.identity };
  });

let open: TestDatabase | null = null;

afterEach(() => {
  open?.close();
  open = null;
});

const start = (options: Parameters<typeof harness>[0] = {}) => {
  const built = harness(options);
  open = built.database;
  return built;
};

describe("sync scheduler", () => {
  it("enqueues a due connection and sends its identity id", async () => {
    const { run, sendBatch } = start();

    const count = await run(
      Effect.gen(function* () {
        yield* seed();
        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(1);
    expect(sendBatch).toHaveBeenCalledTimes(1);

    const sent = sendBatch.mock.calls[0]?.[0];

    expect(sent).toHaveLength(1);
    expect(decodeSyncMessage(sent?.[0]?.body)).toEqual(expect.any(String));
    // The cron staggers delivery so a run's syncs don't burst the limiter.
    const identityId = decodeSyncMessage(sent?.[0]?.body) ?? "";
    expect(sent?.[0]).toMatchObject({ delaySeconds: syncDelaySeconds(identityId) });
  });

  it("spreads delays stably across the window", () => {
    const delays = Array.from({ length: 300 }, (_, i) => syncDelaySeconds(`identity-${i}`));

    expect(syncDelaySeconds("identity-1")).toBe(syncDelaySeconds("identity-1"));
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...delays)).toBeLessThan(syncSpreadSeconds);
    // Roughly even: no single minute of the window holds most of the syncs.
    const perMinute = new Map<number, number>();
    for (const delay of delays) perMinute.set(Math.floor(delay / 60), (perMinute.get(Math.floor(delay / 60)) ?? 0) + 1);
    expect(Math.max(...perMinute.values())).toBeLessThan(80);
  });

  it("skips a connection whose history sync is off, paused or unhealthy", async () => {
    const { run, sendBatch } = start();

    const count = await run(
      Effect.gen(function* () {
        yield* seed({ historySync: "off", externalUserId: "off" });
        // A pause only stands while the account is dormant; a recent visit is
        // resumed on purpose (covered by its own test).
        yield* seed({
          historySync: "paused",
          externalUserId: "paused",
          lastSeenAt: T0 - 200 * 24 * 60 * 60 * 1000,
        });
        yield* seed({ status: "reauth_required", externalUserId: "dead" });
        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(0);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("skips a connection that is not due yet", async () => {
    const { run, sendBatch } = start();

    const count = await run(
      Effect.gen(function* () {
        yield* seed({ nextSyncAfter: T0 + 60_000 });
        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(0);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("skips a disabled service's identities without touching them", async () => {
    const { run, sendBatch } = start({
      flags: { FLAGS_OVERRIDE: '{"service-lastfm":false}' },
      services: [historyService("lastfm")],
    });

    const result = await run(
      Effect.gen(function* () {
        const seeded = yield* seed({ service: "lastfm" });
        const identities = yield* Identities;
        const scheduler = yield* SyncScheduler;
        const count = yield* scheduler.enqueueDue;

        return {
          count,
          row: yield* identities.byId(seeded.identity.id),
        };
      }),
    );

    expect(result.count).toBe(0);
    expect(sendBatch).not.toHaveBeenCalled();
    // The row is exactly as it was: the flag's return must not need a repair.
    expect(result.row?.updatedAt).toBe(SEEDED_AT);
    expect(result.row?.historySync).toBe("on");
    expect(result.row?.nextSyncAfter).toBe(0);
  });

  it("does not resume a paused connection whose service is off", async () => {
    const { run, sendBatch } = start({
      flags: { FLAGS_OVERRIDE: '{"service-lastfm":false}' },
      services: [historyService("lastfm")],
    });

    const result = await run(
      Effect.gen(function* () {
        const seeded = yield* seed({ service: "lastfm", historySync: "paused" });
        const identities = yield* Identities;
        const scheduler = yield* SyncScheduler;
        const count = yield* scheduler.enqueueDue;

        return { count, row: yield* identities.byId(seeded.identity.id) };
      }),
    );

    expect(result.count).toBe(0);
    expect(result.row?.historySync).toBe("paused");
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("skips a service that has no history source", async () => {
    const { run, sendBatch } = start({
      flags: {
        FLAGS_OVERRIDE: '{"service-youtube-music":true}',
      },
      services: [historyService("spotify")],
    });

    const count = await run(
      Effect.gen(function* () {
        yield* seed({ service: "youtube-music" });
        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(0);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("sends due connections in batches the queue accepts", async () => {
    const { run, sendBatch } = start();
    const total = syncQueueBatchSize + 1;

    const count = await run(
      Effect.gen(function* () {
        for (let index = 0; index < total; index += 1) {
          yield* seed({ externalUserId: `ext-${index}` });
        }

        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(total);
    expect(sendBatch).toHaveBeenCalledTimes(2);
    expect(sendBatch.mock.calls[0]?.[0]).toHaveLength(syncQueueBatchSize);
    expect(sendBatch.mock.calls[1]?.[0]).toHaveLength(1);
  });

  it("resumes a paused connection once the account has come back", async () => {
    const { run, sendBatch } = start();

    const result = await run(
      Effect.gen(function* () {
        const seeded = yield* seed({ historySync: "paused" });
        const identities = yield* Identities;
        const scheduler = yield* SyncScheduler;
        const count = yield* scheduler.enqueueDue;

        return { count, row: yield* identities.byId(seeded.identity.id) };
      }),
    );

    expect(result.count).toBe(1);
    expect(result.row?.historySync).toBe("on");
    expect(sendBatch).toHaveBeenCalledTimes(1);
  });

  it("leaves a connection paused while its account is still dormant", async () => {
    const { run, sendBatch } = start();

    const result = await run(
      Effect.gen(function* () {
        const seeded = yield* seed({
          historySync: "paused",
          lastSeenAt: T0 - 200 * 24 * 60 * 60 * 1000,
        });
        const identities = yield* Identities;
        const scheduler = yield* SyncScheduler;
        const count = yield* scheduler.enqueueDue;

        return { count, row: yield* identities.byId(seeded.identity.id) };
      }),
    );

    expect(result.count).toBe(0);
    expect(result.row?.historySync).toBe("paused");
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("does nothing when the only connection's service is off", async () => {
    const { run, sendBatch } = start({
      flags: { FLAGS_OVERRIDE: '{"service-lastfm":false}' },
      services: [historyService("lastfm")],
    });

    const count = await run(
      Effect.gen(function* () {
        yield* seed({ service: "lastfm" });
        const scheduler = yield* SyncScheduler;

        return yield* scheduler.enqueueDue;
      }),
    );

    expect(count).toBe(0);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("acknowledges a body it cannot read", () => {
    expect(decodeSyncMessage({ identityId: "identity-1" })).toBe("identity-1");
    expect(decodeSyncMessage({ spotifyUserId: "legacy" })).toBeNull();
    expect(decodeSyncMessage(null)).toBeNull();
  });
});
