import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Api,
  UpstreamError,
  type Connection,
  type ConnectionsView,
} from "~/api";

import { SessionGroupLive } from "../api";
import { Accounts } from "../db/accounts";
import { Identities, type Identity } from "../db/identities";
import { ConfigGroupLive } from "../handlers/config";
import { MergeGroupLive } from "../handlers/merge";
import { ProfileGroupLive } from "../handlers/profiles";
import { StatsGroupLive } from "../handlers/stats";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { ProfileService } from "../profiles";
import { createRateLimiter } from "../rateLimit";
import { Session } from "../session";
import { SyncQueue } from "../sync/scheduler";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { ConnectionsGroupLive } from "./connections";
import { TransferGroupTestLive } from "./testTransferGroup";
import { BackupGroupTestLive } from "./testBackupGroup";

const origin = "http://spotistats.test";

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  id: "identity-1",
  accountId: "account-1",
  service: "spotify",
  externalUserId: "external-1",
  displayName: "Listener",
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "user-read-recently-played",
  accessTokenEnc: "sealed",
  accessExpiresAt: null,
  refreshTokenEnc: "sealed",
  status: "active",
  historySync: "on",
  historyConsentedAt: 0,
  syncCursor: null,
  nextSyncAfter: 0,
  lastSyncAt: null,
  lastError: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

interface Built {
  readonly dispose: () => Promise<void>;
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
  readonly enqueue: ReturnType<typeof vi.fn>;
  readonly byId: ReturnType<typeof vi.fn>;
  readonly setHistorySync: ReturnType<typeof vi.fn>;
  readonly remove: ReturnType<typeof vi.fn>;
  readonly deleteSource: ReturnType<typeof vi.fn>;
  readonly clock: { now: number };
}

const handlerFor = (options: {
  readonly source?: { readonly FLAGS_OVERRIDE?: string };
  readonly found?: Identity | null;
  readonly rows?: readonly Identity[];
  readonly clock?: { now: number };
  readonly enqueueFails?: boolean;
} = {}): Built => {
  const enqueue = vi.fn(() =>
    options.enqueueFails === true
      ? Effect.fail(
          new UpstreamError({
            service: "queue",
            message: "queue unavailable",
            status: null,
          }),
        )
      : Effect.succeed(1),
  );
  let current = options.found ?? null;
  const byId = vi.fn(() => Effect.succeed(current));
  const rows = options.rows ?? (current === null ? [] : [current]);
  const listByAccount = vi.fn(() => Effect.succeed(rows));
  const setHistorySync = vi.fn(
    (_id: string, historySync: Identity["historySync"]) => {
      if (current !== null) current = { ...current, historySync };

      return Effect.succeed(true);
    },
  );
  const remove = vi.fn(() => Effect.succeed(true));
  const deleteSource = vi.fn(async () => ({ deleted: 12 }));
  const counts = vi.fn(async () => ({
    plays: 0,
    canonicalPlays: 0,
    listeningMs: 0,
    tracks: 0,
    firstPlayedAtMs: null,
    lastPlayedAtMs: null,
    bySource: [
      { source: "spotify" as const, plays: 1734, listeningMs: 0 },
      { source: "lastfm" as const, plays: 12, listeningMs: 0 },
    ],
  }));
  // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
  const stub = { counts, deleteSource } as unknown as DurableObjectStub<UserStore>;
  const userStores = Layer.succeed(UserStores, { forAccount: () => stub });
  const clock = options.clock ?? { now: 0 };
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 60_000,
    now: () => clock.now,
  });

  const api = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: origin })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({}),
    ),
    Layer.provide(
      StatsGroupLive(() => Effect.succeed("account-1")).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(ProfileGroupLive(() => Effect.succeed("account-1"))),
    Layer.provide(
      ConnectionsGroupLive(options.source ?? {}, () =>
        Effect.succeed("account-1"),
      limiter),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Session, {}),
        Layer.mock(Identities, { byId, listByAccount, setHistorySync, remove }),
        Layer.mock(Jobs, {}),
        Layer.mock(Accounts, {}),
        Layer.mock(JobHubs, {
          forJob: () => {
            throw new Error("not used in this test");
          },
        }),
        Layer.succeed(SyncQueue, { enqueue }),
        Layer.succeed(SqlClient, {} as SqlClient),
        userStores,
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  const { dispose, handler } = HttpRouter.toWebHandler(api);
  const web = handler as (request: Request) => Promise<Response>;

  return {
    dispose,
    enqueue,
    byId,
    setHistorySync,
    remove,
    deleteSource,
    clock,
    request: (path, init = {}) => web(new Request(`${origin}${path}`, init)),
  };
};

let built: Built | null = null;

beforeEach(() => {
  built = null;
});

afterEach(async () => {
  await built?.dispose();
  built = null;
});

describe("POST /api/connections/:id/sync", () => {
  it("queues a refresh for the signed-in account's connection", async () => {
    built = handlerFor({ found: identity() });

    const response = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ queued: true });
    expect(built.enqueue).toHaveBeenCalledWith(["identity-1"]);
  });

  it("hides another account's connection", async () => {
    built = handlerFor({ found: identity({ accountId: "account-2" }) });

    const response = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("hides a missing connection", async () => {
    built = handlerFor({ found: null });

    const response = await built.request("/api/connections/missing/sync", {
      method: "POST",
    });

    expect(response.status).toBe(404);
  });

  it("hides a disabled service, as its routes are hidden", async () => {
    built = handlerFor({
      source: { FLAGS_OVERRIDE: '{"service-lastfm":false}' },
      found: identity({ service: "lastfm" }),
    });

    const response = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("has nothing to refresh for a service without history", async () => {
    built = handlerFor({
      source: { FLAGS_OVERRIDE: '{"service-youtube-music":true}' },
      found: identity({ service: "youtube-music" }),
    });

    const response = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("refuses a connection whose sync is off or waiting for a sign-in", async () => {
    for (const row of [
      identity({ historySync: "off" }),
      identity({ historySync: "paused" }),
      identity({ status: "reauth_required" }),
    ]) {
      built = handlerFor({ found: row });

      const response = await built.request("/api/connections/identity-1/sync", {
        method: "POST",
      });

      expect(response.status).toBe(409);
      expect(built.enqueue).not.toHaveBeenCalled();
      await built.dispose();
      built = null;
    }
  });

  it("allows one manual refresh a minute", async () => {
    const clock = { now: 1_000 };
    built = handlerFor({ found: identity(), clock });

    const first = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });
    expect(first.status).toBe(200);

    clock.now += 30_000;

    const second = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({
      _tag: "RateLimited",
      retryAfterMs: 30_000,
    });

    clock.now += 30_000;

    const third = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });
    expect(third.status).toBe(200);
    expect(built.enqueue).toHaveBeenCalledTimes(2);
  });

  it("checks ownership before the rate limit, so a probe cannot spend it", async () => {
    built = handlerFor({ found: identity({ accountId: "account-2" }) });

    await built.request("/api/connections/identity-1/sync", { method: "POST" });
    await built.request("/api/connections/identity-1/sync", { method: "POST" });

    // Both were 404s; the limiter was never consulted for the real id.
    built.byId.mockReturnValue(Effect.succeed(identity()));
    const real = await built.request("/api/connections/identity-1/sync", {
      method: "POST",
    });

    expect(real.status).toBe(200);
  });
});

const twoRows = () => [
  identity(),
  identity({ id: "identity-2", service: "lastfm" }),
];

describe("GET /api/connections", () => {
  it("lists each connection with the play count its source contributed", async () => {
    built = handlerFor({
      found: identity(),
      rows: [identity(), identity({ id: "identity-2", service: "lastfm" })],
    });

    const response = await built.request("/api/connections");

    expect(response.status).toBe(200);
    const body: ConnectionsView = await response.json();

    expect(body.connections).toHaveLength(2);
    expect(body.connections[0]?.identity.id).toBe("identity-1");
    expect(body.connections[0]?.plays).toBe(1734);
    expect(body.connections[1]?.identity.service).toBe("lastfm");
    expect(body.connections[1]?.plays).toBe(12);
  });

  it("never exposes a token or a sync cursor", async () => {
    built = handlerFor({ found: identity() });

    const body: ConnectionsView = await (
      await built.request("/api/connections")
    ).json();

    expect(Object.keys(body.connections[0]?.identity ?? {})).not.toContain(
      "accessTokenEnc",
    );
    expect(Object.keys(body.connections[0]?.identity ?? {})).not.toContain(
      "syncCursor",
    );
  });
});

describe("PATCH /api/connections/:id", () => {
  it("turns history sync on and records consent", async () => {
    built = handlerFor({ found: identity({ historySync: "off" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "on" }),
    });

    expect(response.status).toBe(200);
    const body: Connection = await response.json();

    expect(body.identity.historySync).toBe("on");
    expect(built.setHistorySync).toHaveBeenCalledWith(
      "identity-1",
      "on",
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("turns it off without erasing the consent already given", async () => {
    built = handlerFor({ found: identity({ historySync: "on" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "off" }),
    });

    expect(response.status).toBe(200);
    expect(built.setHistorySync).toHaveBeenCalledWith(
      "identity-1",
      "off",
      null,
      expect.any(Number),
    );
  });

  it("queues an immediate sync when history sync is turned on", async () => {
    built = handlerFor({ found: identity({ historySync: "off" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "on" }),
    });

    expect(response.status).toBe(200);
    expect(built.enqueue).toHaveBeenCalledWith(["identity-1"]);
  });

  it("does not queue when history sync is turned off", async () => {
    built = handlerFor({ found: identity({ historySync: "on" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "off" }),
    });

    expect(response.status).toBe(200);
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("does not queue again when history sync is already on", async () => {
    built = handlerFor({ found: identity({ historySync: "on" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "on" }),
    });

    expect(response.status).toBe(200);
    expect(built.setHistorySync).toHaveBeenCalled();
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("still returns the saved connection when enqueuing fails", async () => {
    built = handlerFor({
      found: identity({ historySync: "off" }),
      enqueueFails: true,
    });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "on" }),
    });

    expect(response.status).toBe(200);
    const body: Connection = await response.json();

    expect(body.identity.historySync).toBe("on");
    expect(built.setHistorySync).toHaveBeenCalledWith(
      "identity-1",
      "on",
      expect.any(Number),
      expect.any(Number),
    );
    expect(built.enqueue).toHaveBeenCalledWith(["identity-1"]);
  });

  it("refuses to switch on a connection waiting for a new sign-in", async () => {
    built = handlerFor({ found: identity({ status: "reauth_required" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "on" }),
    });

    expect(response.status).toBe(409);
    expect(built.setHistorySync).not.toHaveBeenCalled();
    expect(built.enqueue).not.toHaveBeenCalled();
  });

  it("hides another account's connection", async () => {
    built = handlerFor({ found: identity({ accountId: "account-2" }) });

    const response = await built.request("/api/connections/identity-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ historySync: "off" }),
    });

    expect(response.status).toBe(404);
    expect(built.enqueue).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/connections/:id", () => {
  it("keeps the plays by default", async () => {
    built = handlerFor({ found: identity(), rows: twoRows() });

    const response = await built.request("/api/connections/identity-1", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deletedPlays: 0 });
    expect(built.deleteSource).not.toHaveBeenCalled();
    expect(built.remove).toHaveBeenCalledWith("identity-1");
  });

  it("deletes the source's plays when the destructive option is chosen", async () => {
    built = handlerFor({ found: identity(), rows: twoRows() });

    const response = await built.request(
      "/api/connections/identity-1?deleteHistory=true",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deletedPlays: 12 });
    expect(built.deleteSource).toHaveBeenCalledWith("spotify");
    expect(built.remove).toHaveBeenCalledWith("identity-1");
  });

  it("refuses to remove the account's last connection", async () => {
    built = handlerFor({ found: identity() });

    const response = await built.request(
      "/api/connections/identity-1?deleteHistory=true",
      { method: "DELETE" },
    );

    expect(response.status).toBe(409);
    expect(built.remove).not.toHaveBeenCalled();
    expect(built.deleteSource).not.toHaveBeenCalled();
  });

  it("hides another account's connection", async () => {
    built = handlerFor({
      found: identity({ accountId: "account-2" }),
      rows: twoRows(),
    });

    const response = await built.request("/api/connections/identity-1", {
      method: "DELETE",
    });

    expect(response.status).toBe(404);
    expect(built.remove).not.toHaveBeenCalled();
  });
});
