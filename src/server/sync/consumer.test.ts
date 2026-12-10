import { Effect, Layer, Option, Stream } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Accounts } from "../db/accounts";
import { Identities, type HistorySync, type IdentityStatus } from "../db/identities";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { Flags, type FlagsSource } from "../flags";
import {
  ServiceRateLimited,
  ServiceUnauthorized,
  ServiceUpstreamError,
} from "../services/errors";
import type {
  HistoryPage,
  HistorySource,
  MusicService,
} from "../services/MusicService";
import type { HistoryPlay } from "../services/model";
import { MusicServices } from "../services/registry";
import { IdentityTokens, type IdentityTokensService } from "../services/tokens";
import { fakeService } from "../services/testDoubles";
import { UserStores } from "../userStore/client";
import type { IngestBatch } from "../userStore/ingest";
import type { UserStore } from "../userStore/UserStore";
import { SyncConsumer } from "./consumer";

const T0 = 1_760_000_000_000;
const SEEDED_AT = T0 - 100_000;
const minute = 60_000;

const play = (id: string, playedAtMs: number): HistoryPlay => ({
  track: {
    service: "spotify",
    id,
    title: `Track ${id}`,
    artists: ["Artist"],
    durationMs: 200_000,
  },
  playedAtMs,
  precision: "exact",
  sourcePlayId: `${id}:${playedAtMs}`,
});

const history = (fetchSince: HistorySource["fetchSince"]): MusicService =>
  fakeService("spotify", {
    history: Option.some({ precision: "exact", fetchSince }),
  });

const pages = (...items: HistoryPage[]): MusicService =>
  history(() => Stream.fromIterable(items));

interface Harness {
  readonly database: TestDatabase;
  readonly ingest: ReturnType<typeof vi.fn>;
  readonly run: <A, E>(
    program: Effect.Effect<
      A,
      E,
      Identities | Accounts | SyncConsumer
    >,
  ) => Promise<A>;
}

const harness = (options: {
  readonly service?: MusicService;
  readonly flags?: FlagsSource;
  readonly tokens?: IdentityTokensService;
  /** Makes the UserStore RPC refuse, as an unavailable store would. */
  readonly storeFails?: boolean;
} = {}): Harness => {
  const database = createTestDatabase();
  const ingest = vi.fn(async (batch: IngestBatch) => {
    if (options.storeFails === true) {
      throw new Error("the store is unavailable");
    }

    return {
      inserted: batch.plays.length,
      duplicates: 0,
      skipped: 0,
    };
  });

  const userStores = Layer.succeed(UserStores, {
    forAccount: () =>
      // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
      ({ ingest } as unknown as DurableObjectStub<UserStore>),
  });

  const tokens = Layer.succeed(
    IdentityTokens,
    options.tokens ?? {
      get: () => Effect.succeed({ accessToken: "access", expiresAtMs: null }),
    },
  );

  const services = options.service ?? pages();

  const layer = SyncConsumer.layer({ now: () => T0 }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Identities.layer,
        Accounts.layer,
        userStores,
        tokens,
        MusicServices.layer([services]).pipe(
          Layer.provide(Flags.layer(options.flags ?? {})),
        ),
      ),
    ),
  );

  return {
    database,
    ingest,
    run: (program) =>
      database.run((sql) =>
        program.pipe(
          Effect.provide(layer),
          Effect.provideService(SqlClient, sql),
        ),
      ),
  };
};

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

interface Seed {
  readonly service?: string;
  readonly historySync?: HistorySync;
  readonly status?: IdentityStatus;
  readonly cursor?: string | null;
}

const seed = (options: Seed = {}) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const identities = yield* Identities;

    const account = yield* accounts.create({ displayName: "Listener" }, SEEDED_AT);
    const linked = yield* identities.link(
      {
        accountId: account.id,
        service: options.service ?? "spotify",
        externalUserId: "external-1",
        accessTokenEnc: "sealed",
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

    if (options.cursor !== undefined) {
      yield* identities.recordSyncSuccess(
        linked.identity.id,
        { cursor: options.cursor, nextSyncAfter: 0 },
        SEEDED_AT,
      );
    }

    return { account, identity: linked.identity };
  });

describe("sync consumer", () => {
  it("ingests new plays and records the cursor and the next run", async () => {
    const { run, ingest } = start({
      service: pages({ plays: [play("a", T0 - 5_000)], nextCursor: "2000" }),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toMatchObject({
      _tag: "synced",
      inserted: 1,
      duplicates: 0,
      pages: 1,
    });
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest.mock.calls[0]?.[0]).toMatchObject({ source: "spotify" });
    expect(result.row?.syncCursor).toBe("2000");
    expect(result.row?.lastSyncAt).toBe(T0);
    expect(result.row?.nextSyncAfter).toBe(T0 + 15 * minute);
    expect(result.row?.lastError).toBeNull();
  });

  it("keeps the previous cursor when a page has no newer position", async () => {
    const { run } = start({
      service: pages(
        { plays: [play("a", T0 - 5_000)], nextCursor: "2000" },
        { plays: [play("b", T0 - 1_000)], nextCursor: null },
      ),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed({ cursor: "1000" });
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toMatchObject({ pages: 2, inserted: 2 });
    expect(result.row?.syncCursor).toBe("2000");
  });

  it("stops after the page cap so one run cannot stream forever", async () => {
    const many: HistoryPage[] = Array.from({ length: 25 }, (_, index) => ({
      plays: [play(`track-${index}`, T0 - index * 1_000)],
      nextCursor: String(index + 1),
    }));
    const { run } = start({ service: pages(...many) });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toMatchObject({ pages: 20, inserted: 20 });
    expect(result.row?.syncCursor).toBe("20");
  });

  it("does not write an empty page to the store", async () => {
    const { run, ingest } = start({
      service: pages({ plays: [], nextCursor: "2000" }),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;

        return yield* consumer.sync(identity.id);
      }),
    );

    expect(result).toMatchObject({ _tag: "synced", inserted: 0, pages: 1 });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("asks for a reconnect when the credential is rejected", async () => {
    const { run } = start({
      service: history(() =>
        Stream.fromEffect(
          Effect.fail(
            new ServiceUnauthorized({ service: "spotify", message: "rejected" }),
          ),
        ),
      ),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({
      _tag: "failed",
      permanent: true,
      retryAt: null,
    });
    expect(result.row?.status).toBe("reauth_required");
    expect(result.row?.lastError).toContain("rejected");
  });

  it("keeps retrying a rejected request instead of demanding a reconnect", async () => {
    // A 400 is a bad request, not a dead authorization; asking the user to sign
    // in again over it would demand a fix that cannot work (T13 keeps the
    // existing sync's rule).
    const { run } = start({
      service: history(() =>
        Stream.fromEffect(
          Effect.fail(
            new ServiceUpstreamError({
              service: "spotify",
              status: 400,
              message: "Invalid timestamp",
            }),
          ),
        ),
      ),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({
      _tag: "failed",
      permanent: false,
      retryAt: T0 + 15 * minute,
    });
    expect(result.row?.status).toBe("active");
    expect(result.row?.lastError).toBe("spotify: Invalid timestamp");
    expect(result.row?.nextSyncAfter).toBe(T0 + 15 * minute);
  });

  it("honours the limiter's retry hint", async () => {
    const { run } = start({
      service: history(() =>
        Stream.fromEffect(
          Effect.fail(new ServiceRateLimited({ retryAfterMs: 90_000 })),
        ),
      ),
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        yield* consumer.sync(identity.id);

        return yield* identities.byId(identity.id);
      }),
    );

    expect(result?.nextSyncAfter).toBe(T0 + 90_000);
    expect(result?.status).toBe("active");
  });

  it("keeps the connection enabled when the app's own secret is rejected", async () => {
    // Ported from the old worker test: a rotated client secret is not the
    // user's problem, so the row stays active and the cron retries.
    const { run } = start({
      tokens: {
        get: () =>
          Effect.fail(
            new ServiceUpstreamError({
              service: "spotify",
              status: 400,
              message: 'spotify failed (400): {"error":"invalid_client"}',
            }),
          ),
      },
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({
      _tag: "failed",
      permanent: false,
      retryAt: T0 + 15 * minute,
    });
    expect(result.row?.status).toBe("active");
    expect(result.row?.lastError).toContain("invalid_client");
    expect(result.row?.nextSyncAfter).toBe(T0 + 15 * minute);
  });

  it("records a store failure as a retryable sync failure", async () => {
    const { run } = start({
      service: pages({ plays: [play("a", T0 - 1_000)], nextCursor: "2000" }),
      storeFails: true,
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed();
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({
      _tag: "failed",
      permanent: false,
      retryAt: T0 + 15 * minute,
    });
    expect(result.row?.status).toBe("active");
    expect(result.row?.lastError).toContain("Failed to write the synced plays");
    // The cursor stays where it was, so the next run re-reads and dedupes.
    expect(result.row?.syncCursor).toBeNull();
  });

  it("leaves a connection with history sync off untouched", async () => {
    const { run, ingest } = start();

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed({ historySync: "off" });
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({ _tag: "skipped", reason: "not-enabled" });
    expect(result.row?.updatedAt).toBe(SEEDED_AT);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("leaves a disabled service's identity untouched", async () => {
    const { run, ingest } = start({
      service: fakeService("lastfm", {
        history: Option.some({
          precision: "exact",
          fetchSince: () => Stream.empty,
        }),
      }),
      flags: { FLAGS_OVERRIDE: '{"service-lastfm":false}' },
    });

    const result = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed({ service: "lastfm" });
        const consumer = yield* SyncConsumer;
        const identities = yield* Identities;
        const outcome = yield* consumer.sync(identity.id);

        return { outcome, row: yield* identities.byId(identity.id) };
      }),
    );

    expect(result.outcome).toEqual({ _tag: "skipped", reason: "disabled" });
    expect(result.row?.updatedAt).toBe(SEEDED_AT);
    expect(result.row?.historySync).toBe("on");
    expect(ingest).not.toHaveBeenCalled();
  });

  it("ignores a service that has no history source", async () => {
    const { run, ingest } = start();

    const outcome = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed({ service: "soundcloud" });
        const consumer = yield* SyncConsumer;

        return yield* consumer.sync(identity.id);
      }),
    );

    expect(outcome).toEqual({ _tag: "skipped", reason: "unsupported" });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("ignores a message for a deleted connection", async () => {
    const { run } = start();

    const outcome = await run(
      Effect.gen(function* () {
        const consumer = yield* SyncConsumer;

        return yield* consumer.sync("missing-identity");
      }),
    );

    expect(outcome).toEqual({ _tag: "skipped", reason: "missing" });
  });

  it("does not re-sync a connection already waiting for a sign-in", async () => {
    const { run, ingest } = start();

    const outcome = await run(
      Effect.gen(function* () {
        const { identity } = yield* seed({ status: "reauth_required" });
        const consumer = yield* SyncConsumer;

        return yield* consumer.sync(identity.id);
      }),
    );

    expect(outcome).toEqual({ _tag: "skipped", reason: "inactive" });
    expect(ingest).not.toHaveBeenCalled();
  });
});
