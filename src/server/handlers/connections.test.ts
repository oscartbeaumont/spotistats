import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Api } from "~/api";

import { AccountGroupLive, SessionGroupLive } from "../api";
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
import { Spotify } from "../spotify";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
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

const userStores = Layer.succeed(UserStores, {
  // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
  forAccount: () => ({}) as unknown as DurableObjectStub<UserStore>,
});

interface Built {
  readonly dispose: () => Promise<void>;
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
  readonly enqueue: ReturnType<typeof vi.fn>;
  readonly byId: ReturnType<typeof vi.fn>;
  readonly clock: { now: number };
}

const handlerFor = (options: {
  readonly source?: { readonly FLAGS_OVERRIDE?: string };
  readonly found?: Identity | null;
  readonly clock?: { now: number };
} = {}): Built => {
  const enqueue = vi.fn(() => Effect.succeed(1));
  const byId = vi.fn(() => Effect.succeed(options.found ?? null));
  const clock = options.clock ?? { now: 0 };
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 60_000,
    now: () => clock.now,
  });

  const api = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: origin })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
    ),
    Layer.provide(
      StatsGroupLive(() => Effect.succeed("account-1")).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(ProfileGroupLive({}, () => Effect.succeed("account-1"))),
    Layer.provide(
      ConnectionsGroupLive(options.source ?? {}, () =>
        Effect.succeed("account-1"),
      limiter),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        Layer.mock(Session, {}),
        Layer.mock(Identities, { byId }),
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
      source: { FLAGS_OVERRIDE: '{"service-spotify":false}' },
      found: identity(),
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
