import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, describe, expect, it } from "vitest";

import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Jobs } from "../db/jobs";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { JobHubs, type JobHubStub } from "../jobs/hub";
import { ProfileService } from "../profiles";
import type { FlagsSource } from "../flags";
import type { MusicService } from "../services/MusicService";
import { fakeService } from "../services/testDoubles";
import { DailyMaintenance } from "./daily";

const T0 = 1_760_000_000_000;
const day = 24 * 60 * 60 * 1000;

interface Options {
  readonly releasedNames?: number;
  readonly flags?: FlagsSource;
  readonly services?: readonly MusicService[];
}

const harness = (options: Options = {}) => {
  const database: TestDatabase = createTestDatabase();
  const deletedHubs: string[] = [];
  const services = options.services ?? [
    fakeService("spotify"),
    fakeService("apple-music"),
  ];

  const hubs = Layer.succeed(JobHubs, {
    forJob: (jobId) =>
      // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
      ({
        delete: async () => {
          deletedHubs.push(jobId);
        },
      } as unknown as JobHubStub),
  });

  const profiles = Layer.mock(ProfileService, {
    releaseExpired: Effect.succeed(options.releasedNames ?? 0),
  });

  const layer = DailyMaintenance.layer({
    source: options.flags ?? {},
    services,
    now: () => T0,
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Identities.layer,
        Accounts.layer,
        Jobs.layer,
        profiles,
        hubs,
      ),
    ),
  );

  return {
    database,
    deletedHubs,
    run: <A, E>(
      program: Effect.Effect<
        A,
        E,
        | Identities
        | Accounts
        | Jobs
        | DailyMaintenance
        | ProfileService
      >,
    ) =>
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

const start = (options: Options = {}) => {
  const built = harness(options);
  open = built.database;
  return built;
};

/** Apple Music is off by default; these cases switch it on explicitly. */
const appleEnabled: FlagsSource = {
  FLAGS_OVERRIDE: '{"service-apple-music":true}',
};

const connection = (options: {
  readonly service?: string;
  readonly externalUserId?: string;
  readonly lastSeenAt: number;
  readonly accessExpiresAt?: number | null;
}) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const identities = yield* Identities;

    const account = yield* accounts.create(
      { displayName: "Listener" },
      options.lastSeenAt,
    );
    const linked = yield* identities.link(
      {
        accountId: account.id,
        service: options.service ?? "spotify",
        externalUserId: options.externalUserId ?? "external-1",
        accessTokenEnc: "sealed",
        accessExpiresAt: options.accessExpiresAt ?? null,
      },
      options.lastSeenAt,
    );

    yield* identities.setHistorySync(
      linked.identity.id,
      "on",
      options.lastSeenAt,
      options.lastSeenAt,
    );

    return { account, identity: linked.identity };
  });

describe("daily maintenance", () => {
  it("pauses connections whose account has not visited for six months", async () => {
    const { run } = start();

    const result = await run(
      Effect.gen(function* () {
        const stale = yield* connection({
          lastSeenAt: T0 - 200 * day,
          externalUserId: "stale",
        });
        const recent = yield* connection({
          lastSeenAt: T0 - 10 * day,
          externalUserId: "recent",
        });

        const daily = yield* DailyMaintenance;
        const identities = yield* Identities;
        const report = yield* daily.run;

        return {
          report,
          stale: yield* identities.byId(stale.identity.id),
          recent: yield* identities.byId(recent.identity.id),
        };
      }),
    );

    expect(result.report.paused).toBe(1);
    expect(result.stale?.historySync).toBe("paused");
    expect(result.recent?.historySync).toBe("on");
  });

  it("flags an Apple Music sign-in that lapses within a week", async () => {
    const { run } = start({ flags: appleEnabled });

    const result = await run(
      Effect.gen(function* () {
        const apple = yield* connection({
          service: "apple-music",
          externalUserId: "apple",
          lastSeenAt: T0,
          accessExpiresAt: T0 + 3 * day,
        });
        const spotify = yield* connection({
          service: "spotify",
          externalUserId: "spotify",
          lastSeenAt: T0,
          // Spotify's access token is refreshed hourly, so its expiry is not a
          // reason to ask the user for anything.
          accessExpiresAt: T0 + day,
        });

        const daily = yield* DailyMaintenance;
        const identities = yield* Identities;
        const report = yield* daily.run;

        return {
          report,
          apple: yield* identities.byId(apple.identity.id),
          spotify: yield* identities.byId(spotify.identity.id),
        };
      }),
    );

    expect(result.report.flagged).toBe(1);
    expect(result.apple?.status).toBe("reauth_required");
    expect(result.apple?.lastError).toContain(
      new Date(T0 + 3 * day).toISOString().slice(0, 10),
    );
    expect(result.spotify?.status).toBe("active");
    expect(result.spotify?.lastError).toBeNull();
  });

  it("does not flag a credential expiring beyond the warning window", async () => {
    const { run } = start({ flags: appleEnabled });

    const report = await run(
      Effect.gen(function* () {
        yield* connection({
          service: "apple-music",
          lastSeenAt: T0,
          accessExpiresAt: T0 + 30 * day,
        });

        const daily = yield* DailyMaintenance;

        return yield* daily.run;
      }),
    );

    expect(report.flagged).toBe(0);
  });

  it("does not flag an expiring credential whose service is off", async () => {
    const { run } = start();

    const result = await run(
      Effect.gen(function* () {
        const apple = yield* connection({
          service: "apple-music",
          externalUserId: "apple",
          lastSeenAt: T0,
          accessExpiresAt: T0 + 3 * day,
        });

        const daily = yield* DailyMaintenance;
        const identities = yield* Identities;
        const report = yield* daily.run;

        return {
          report,
          row: yield* identities.byId(apple.identity.id),
        };
      }),
    );

    expect(result.report.flagged).toBe(0);
    expect(result.row?.status).toBe("active");
    expect(result.row?.lastError).toBeNull();
  });

  it("does not pause a dormant connection whose service is off", async () => {
    const { run } = start();

    const result = await run(
      Effect.gen(function* () {
        const apple = yield* connection({
          service: "apple-music",
          externalUserId: "apple",
          lastSeenAt: T0 - 200 * day,
        });

        const daily = yield* DailyMaintenance;
        const identities = yield* Identities;
        const report = yield* daily.run;

        return {
          report,
          row: yield* identities.byId(apple.identity.id),
        };
      }),
    );

    expect(result.report.paused).toBe(0);
    expect(result.row?.historySync).toBe("on");
    expect(result.row?.updatedAt).toBe(T0 - 200 * day);
  });

  it("releases expired usernames through the profiles service", async () => {
    const { run } = start({ releasedNames: 3 });

    const report = await run(
      Effect.gen(function* () {
        const daily = yield* DailyMaintenance;

        return yield* daily.run;
      }),
    );

    expect(report.usernamesReleased).toBe(3);
  });

  it("deletes finished jobs after ninety days and clears their hubs", async () => {
    const { run, deletedHubs } = start();

    const result = await run(
      Effect.gen(function* () {
        const accounts = yield* Accounts;
        const account = yield* accounts.create({ displayName: "Listener" }, T0);
        const jobs = yield* Jobs;

        const old = yield* jobs.create(
          { accountId: account.id, kind: "import", paramsJson: "{}" },
          T0 - 100 * day,
        );
        const recent = yield* jobs.create(
          { accountId: account.id, kind: "import", paramsJson: "{}" },
          T0 - 10 * day,
        );

        yield* jobs.finish(
          old.id,
          { status: "succeeded", resultJson: null, error: null },
          T0 - 91 * day,
        );
        yield* jobs.finish(
          recent.id,
          { status: "succeeded", resultJson: null, error: null },
          T0 - 9 * day,
        );

        const daily = yield* DailyMaintenance;
        const report = yield* daily.run;

        return {
          report,
          oldJob: yield* jobs.byId(old.id),
          recentJob: yield* jobs.byId(recent.id),
          oldId: old.id,
        };
      }),
    );

    expect(result.report.jobsRemoved).toBe(1);
    expect(result.report.hubsRemoved).toBe(1);
    expect(deletedHubs).toEqual([result.oldId]);
    expect(result.oldJob).toBeNull();
    expect(result.recentJob).not.toBeNull();
  });

  it("never deletes a job that has not finished", async () => {
    const { run, deletedHubs } = start();

    const result = await run(
      Effect.gen(function* () {
        const accounts = yield* Accounts;
        const account = yield* accounts.create({ displayName: "Listener" }, T0);
        const jobs = yield* Jobs;

        const running = yield* jobs.create(
          { accountId: account.id, kind: "transfer", paramsJson: "{}" },
          T0 - 200 * day,
        );

        const daily = yield* DailyMaintenance;
        const report = yield* daily.run;

        return { report, job: yield* jobs.byId(running.id) };
      }),
    );

    expect(result.report.jobsRemoved).toBe(0);
    expect(deletedHubs).toEqual([]);
    expect(result.job).not.toBeNull();
  });
});
