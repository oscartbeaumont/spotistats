import { createHash } from "node:crypto";

import { D1Client } from "@effect/sql-d1";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Api } from "~/api";
import type { JobEvent } from "~/api/jobs";
import { initialJobSnapshot } from "~/lib/jobs";

import { AccountGroupLive, SessionGroupLive } from "../api";
import { createMergeOffer, mergeOfferLifetimeMs } from "../auth/mergeOffer";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Profiles } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { ConfigGroupLive } from "./config";
import { ConnectionsGroupLive } from "./connections";
import { MergeGroupLive } from "./merge";
import { ProfileGroupLive } from "./profiles";
import { StatsGroupLive } from "./stats";
import { TransferGroupTestLive } from "./testTransferGroup";
import { BackupGroupTestLive } from "./testBackupGroup";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs, type JobHubStub } from "../jobs/hub";
import { JobsLive } from "../jobs/jobs";
import { JobWorkflows, type JobWorkflowsShape } from "../jobs/workflows";
import { ProfileService } from "../profiles";
import { Session } from "../session";
import { Spotify } from "../spotify";
import { SqliteD1 } from "../sqliteD1";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";

/**
 * `POST /api/account/merge` refuses everything but a genuine, unexpired offer
 * issued for the signed-in account, and then queues one merge job.
 */

const origin = "http://spotistats.test";
const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const sessionId = createHash("sha256").update(token).digest("hex");
const secret = "test-merge-offer-secret";

let test: TestDatabase;
let events: JobEvent[];
let started: { readonly kind: string; readonly instanceId: string }[];
let dispose: (() => Promise<void>) | undefined;
let request: (path: string, init?: RequestInit) => Promise<Response>;

const hub: JobHubStub = {
  publish: async (event) => {
    events.push(event);

    return { kind: "published", snapshot: initialJobSnapshot(0), syncError: null };
  },
  snapshot: async () => initialJobSnapshot(0),
  putItemRows: async () => ({ inserted: 0 }),
  delete: async () => {},
  items: async () => ({ items: [], nextCursor: null, total: 0 }),
  fetch: async () => new Response(null, { status: 101 }),
};

const workflows: JobWorkflowsShape = {
  start: (kind, instanceId) => {
    started.push({ kind, instanceId });

    return Effect.void;
  },
  terminate: () => Effect.void,
};

const signedIn = (init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    ...init.headers,
    Cookie: `ss_session=${token}`,
  },
});

const post = (body: unknown, init: RequestInit = {}) =>
  request(
    "/api/account/merge",
    signedIn({
      ...init,
      method: "POST",
      headers: { "Content-Type": "application/json", ...init.headers },
      body: JSON.stringify(body),
    }),
  );

/** Posts one offer and reads the job the route returned. */
const submit = async (token: string) => {
  const response = await post({ offer: token });

  return {
    status: response.status,
    job: await response.json<{ readonly id: string }>(),
  };
};

/**
 * The history counts the preview reads. The survivor and the merged account
 * get different numbers so the test proves the summary follows the account id
 * instead of accidentally reading the same store twice.
 */
const historyCounts = (accountId: string) => ({
  plays: accountId === "account-2" ? 7 : 12,
  canonicalPlays: accountId === "account-2" ? 6 : 10,
  tracks: accountId === "account-2" ? 3 : 4,
  firstPlayedAtMs: null,
  lastPlayedAtMs: null,
  bySource: [],
});

const offer = (survivor: string, merged: string, at = Date.now()) =>
  Effect.runPromise(
    createMergeOffer(
      secret,
      { survivorAccountId: survivor, mergedAccountId: merged },
      at,
    ),
  );

const build = async () => {
  const database = Layer.orDie(
    D1Client.layer({ db: new SqliteD1(test.database) }),
  );
  const session = Session.layer.pipe(
    Layer.provide(
      Layer.merge(Accounts.layer, Sessions.layer).pipe(Layer.provide(database)),
    ),
  );
  const jobs = JobsLive().pipe(
    Layer.provide(Layer.succeed(JobHubs, { forJob: () => hub })),
    Layer.provide(Layer.succeed(JobWorkflows, workflows)),
    Layer.provide(database),
  );

  const api = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: secret })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      StatsGroupLive(() => Effect.succeed("account-1")).pipe(
        Layer.provide(
          Layer.succeed(UserStores, {
            forAccount: () =>
              // oxlint-disable-next-line quality/no-chained-type-assertions -- this test never reads a store
              ({}) as unknown as DurableObjectStub<never>,
          }),
        ),
      ),
    ),
    Layer.provide(ProfileGroupLive({}, () => Effect.succeed("account-1"))),
    Layer.provide(ConnectionsGroupLive({}, () => Effect.succeed("account-1"))),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: origin })),
    Layer.provide(ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' })),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        Accounts.layer.pipe(Layer.provide(database)),
        Identities.layer.pipe(Layer.provide(database)),
        Profiles.layer.pipe(Layer.provide(database)),
        Layer.succeed(UserStores, {
          forAccount: (accountId: string) =>
            // oxlint-disable-next-line quality/no-chained-type-assertions -- the test only calls counts
            ({
              counts: async () => historyCounts(accountId),
            }) as unknown as DurableObjectStub<UserStore>,
        }),
        Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
        jobs,
        database,
        session,
        Layer.succeed(JobHubs, { forJob: () => hub }),
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  const handler = HttpRouter.toWebHandler(api);
  const web = handler.handler as (value: Request) => Promise<Response>;

  return {
    dispose: handler.dispose,
    request: (path: string, init: RequestInit = {}) =>
      web(new Request(`${origin}${path}`, init)),
  };
};

beforeEach(async () => {
  test = createTestDatabase();
  events = [];
  started = [];

  const now = Date.now();

  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'UTC', ?, ?, ?), ('account-2', 'Old', 'UTC', ?, ?, ?)",
    )
    .run(now, now, now, now, now, now);
  test.database
    .prepare(
      "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at) VALUES (?, 'account-1', ?, ?, ?)",
    )
    .run(sessionId, now, now + 86_400_000, now);
  test.database
    .prepare(
      "INSERT INTO identities (id, account_id, service, external_user_id, scopes, status, history_sync, next_sync_after, created_at, updated_at) VALUES ('identity-1', 'account-1', 'spotify', 'oscar', '', 'active', 'off', 0, ?, ?), ('identity-2', 'account-2', 'apple-music', 'apple-sub', '', 'active', 'off', 0, ?, ?)",
    )
    .run(now, now, now, now);

  const built = await build();

  dispose = built.dispose;
  request = built.request;
});

afterEach(async () => {
  await dispose?.();
  test.close();
});

describe("the account merge API", () => {
  it("requires a session", async () => {
    const response = await request("/api/account/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ offer: await offer("account-1", "account-2") }),
    });

    expect(response.status).toBe(401);
  });

  it("creates a merge job and starts its workflow", async () => {
    const response = await post({
      offer: await offer("account-1", "account-2"),
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      kind: "merge",
      status: "queued",
      params: {
        survivorAccountId: "account-1",
        mergedAccountId: "account-2",
      },
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ kind: "merge" });
  });

  it("reuses the running job when the same offer is submitted twice", async () => {
    const token = await offer("account-1", "account-2");
    const first = await submit(token);
    const second = await submit(token);

    expect(second.status).toBe(200);
    expect(second.job.id).toBe(first.job.id);
    expect(started).toHaveLength(1);
  });

  it("reuses the running job for a second offer naming the same pair", async () => {
    const first = await submit(await offer("account-1", "account-2"));
    const second = await submit(
      await offer("account-1", "account-2", Date.now() + 1_000),
    );

    expect(second.job.id).toBe(first.job.id);
    expect(started).toHaveLength(1);
  });

  it("rejects a tampered offer", async () => {
    const genuine = await offer("account-1", "account-2");
    const tampered = `${genuine.slice(0, -1)}${genuine.endsWith("A") ? "B" : "A"}`;

    const response = await post({ offer: tampered });

    expect(response.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  it("rejects an expired offer", async () => {
    const response = await post({
      offer: await offer(
        "account-1",
        "account-2",
        Date.now() - mergeOfferLifetimeMs - 1_000,
      ),
    });

    expect(response.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  it("rejects an offer issued for another account", async () => {
    const response = await post({
      offer: await offer("account-2", "account-1"),
    });

    expect(response.status).toBe(403);
    expect(started).toHaveLength(0);
  });

  it("rejects an offer naming the signed-in account twice", async () => {
    const response = await post({ offer: await offer("account-1", "account-1") });

    expect(response.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  it("answers 404 when the merged account is gone", async () => {
    const response = await post({
      offer: await offer("account-1", "account-missing"),
    });

    expect(response.status).toBe(404);
    expect(started).toHaveLength(0);
  });
});

const preview = (token: string) =>
  request(`/api/account/merge?offer=${encodeURIComponent(token)}`, signedIn());

describe("the merge preview API", () => {
  it("shows both accounts and their history for a genuine offer", async () => {
    const response = await preview(await offer("account-1", "account-2"));
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      survivor: {
        id: "account-1",
        displayName: "Oscar",
        username: null,
        plays: 10,
        tracks: 4,
        services: ["spotify"],
      },
      merged: {
        id: "account-2",
        displayName: "Old",
        plays: 6,
        tracks: 3,
        services: ["apple-music"],
      },
    });
  });

  it("requires a session", async () => {
    const response = await request(
      `/api/account/merge?offer=${encodeURIComponent(
        await offer("account-1", "account-2"),
      )}`,
    );

    expect(response.status).toBe(401);
  });

  it("refuses an offer issued for another account", async () => {
    const response = await preview(await offer("account-2", "account-1"));

    expect(response.status).toBe(403);
  });

  it("rejects a tampered offer before naming either account", async () => {
    const genuine = await offer("account-1", "account-2");
    const tampered = `${genuine.slice(0, -1)}${genuine.endsWith("A") ? "B" : "A"}`;
    const response = await preview(tampered);
    const body: unknown = await response.json();

    expect(response.status).toBe(400);
    expect(JSON.stringify(body)).toContain("invalid");
    expect(JSON.stringify(body)).not.toContain("account-2");
  });

  it("rejects an expired offer", async () => {
    const response = await preview(
      await offer(
        "account-1",
        "account-2",
        Date.now() - mergeOfferLifetimeMs - 1_000,
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("expired");
  });

  it("answers 404 when the merged account is gone", async () => {
    const response = await preview(await offer("account-1", "account-missing"));

    expect(response.status).toBe(404);
  });
});
