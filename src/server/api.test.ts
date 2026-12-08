import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Api, type WeeklyAccess } from "~/api";

import { AccountGroupLive, SessionGroupLive, withAccount } from "./api";
import { Accounts, type Account } from "./db/accounts";
import { Identities, type Identity } from "./db/identities";
import type { Session as SessionRow } from "./db/sessions";
import { ConfigGroupLive } from "./handlers/config";
import { ConnectionsGroupLive } from "./handlers/connections";
import { MergeGroupLive } from "./handlers/merge";
import { ProfileGroupLive } from "./handlers/profiles";
import { StatsGroupLive } from "./handlers/stats";
import { ImportGroupLive } from "./imports/api";
import { JobGroupLive } from "./jobs/api";
import { SyncQueue } from "./sync/scheduler";
import { JobHubs } from "./jobs/hub";
import { Jobs } from "./jobs/jobs";
import { ProfileService } from "./profiles";
import { CAPABILITIES } from "./services/capabilities";
import {
  Session,
  type SessionRequest,
  type SessionResolution,
} from "./session";
import { Spotify, type SpotifyProfile } from "./spotify";
import { Tracking } from "./tracking";
import { UserStores } from "./userStore/client";
import type { UserStore } from "./userStore/UserStore";
import { TransferGroupTestLive } from "./handlers/testTransferGroup";
import { BackupGroupTestLive } from "./handlers/testBackupGroup";

/** These tests never call stats; the stub exists only to complete the layer. */
const userStores = Layer.succeed(UserStores, {
  forAccount: () => ({}) as DurableObjectStub<UserStore>,
});

const profile: SpotifyProfile = {
  id: "owner",
  display_name: "Demo",
  email: "demo@example.com",
  uri: "spotify:user:owner",
  external_urls: { spotify: "https://open.spotify.com/user/owner" },
  followers: { total: 0 },
};

const spotify = {
  profile: vi.fn((_token: string) => Effect.succeed(profile)),
};

const tracking = {
  weeklyAccess: vi.fn(
    (_id: string): Effect.Effect<WeeklyAccess> =>
      Effect.succeed({ enabled: true, firstPlayedAtMs: 1 }),
  ),
  weeklyHistory: vi.fn(() => Effect.succeed({ weeks: [], hasMore: false })),
  weeklyInsights: vi.fn(() => Effect.die("not needed in this test")),
};

const account: Account = {
  id: "account-1",
  displayName: "Oscar",
  avatarUrl: null,
  timezone: "Europe/London",
  createdAt: 1_000,
  updatedAt: 2_000,
  lastSeenAt: 2_000,
  deletedAt: null,
};

const sessionRow: SessionRow = {
  id: "hashed-token",
  accountId: account.id,
  createdAt: 1_000,
  expiresAt: 2_000,
  lastSeenAt: 1_000,
  userAgent: "Safari",
};

const identity: Identity = {
  id: "identity-1",
  accountId: account.id,
  service: "spotify",
  externalUserId: "owner",
  displayName: "Demo",
  email: "demo@example.com",
  avatarUrl: "https://example.test/avatar.png",
  scopes: "user-read-email",
  accessTokenEnc: "v1.sealed-access-token",
  accessExpiresAt: 5_000,
  refreshTokenEnc: "v1.sealed-refresh-token",
  status: "active",
  historySync: "on",
  historyConsentedAt: 1_000,
  syncCursor: "1700000000000",
  nextSyncAfter: 0,
  lastSyncAt: 2_000,
  lastError: null,
  createdAt: 1_000,
  updatedAt: 2_000,
};

const session = {
  create: vi.fn(),
  resolve: vi.fn(
    (_request: SessionRequest): Effect.Effect<SessionResolution | null> =>
      Effect.succeed(null),
  ),
  destroy: vi.fn((_token: string) => Effect.succeed(true)),
};

const identities = {
  listByAccount: vi.fn((_accountId: string) =>
    Effect.succeed<ReadonlyArray<Identity>>([]),
  ),
};

/** What `GET /api/config` and `GET /api/session` report with no Flagship. */
const flagDefaults = {
  services: {
    spotify: { enabled: true, capabilities: CAPABILITIES.spotify },
    "apple-music": {
      enabled: false,
      capabilities: CAPABILITIES["apple-music"],
    },
    "youtube-music": {
      enabled: false,
      capabilities: CAPABILITIES["youtube-music"],
    },
    lastfm: { enabled: false, capabilities: CAPABILITIES.lastfm },
    soundcloud: { enabled: false, capabilities: CAPABILITIES.soundcloud },
  },
  features: {
    "feature-transfers": false,
    "feature-public-profiles": false,
    "feature-file-imports": true,
  },
};

const ApiLayer = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(AccountGroupLive),
  // The config and session groups need no bindings in this test; every flag
  // falls back to its default because no Flagship binding is provided.
  Layer.provide(ConfigGroupLive({})),
  Layer.provide(SessionGroupLive({})),
  Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
  Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: "http://spotistats.test" })),
  Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
  // File imports are off in these tests; the group only completes the Api.
  Layer.provide(
    ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
  ),
  // These tests exercise the session and legacy Spotify routes; the stats
  // handlers still need their group completed, so they take the same session
  // resolver the worker uses and a store stub they never call.
  Layer.provide(
    StatsGroupLive((request) =>
      withAccount(request, ({ account }) => Effect.succeed(account.id)),
    ).pipe(Layer.provide(userStores)),
  ),
  // Profiles are not under test here either; the group is completed so the
  // shared Api layer builds.
  Layer.provide(
    ProfileGroupLive({}, (request) =>
      withAccount(request, ({ account }) => Effect.succeed(account.id)),
    ),
  ),
  // T13's manual refresh only completes the Api here; its queue is unused.
  Layer.provide(
    ConnectionsGroupLive({}, (request) =>
      withAccount(request, ({ account }) => Effect.succeed(account.id)),
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ProfileService, {}),
      Layer.mock(Spotify, spotify),
      Layer.mock(Tracking, tracking),
      Layer.mock(Session, session),
      Layer.mock(Identities, identities),
      Layer.mock(Jobs, {}),
      Layer.mock(Accounts, {}),
      Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
      Layer.mock(JobHubs, {
        forJob: () => {
          throw new Error("not used in this test");
        },
      }),
      Layer.succeed(SqlClient, {} as SqlClient),
      userStores,
    ),
  ),
  Layer.provide(HttpServer.layerServices),
);

const { dispose, handler: routedHandler } = HttpRouter.toWebHandler(ApiLayer);
// The generic layer retains service requirements from handlers this test does
// not call. At runtime the weekly handlers resolve only the provided mocks.
const handler = routedHandler as (request: Request) => Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  tracking.weeklyAccess.mockReturnValue(
    Effect.succeed({ enabled: true, firstPlayedAtMs: 1 }),
  );
  session.resolve.mockReturnValue(Effect.succeed(null));
  identities.listByAccount.mockReturnValue(Effect.succeed([]));
});

afterAll(() => dispose());

const signedIn = () =>
  session.resolve.mockReturnValue(
    Effect.succeed({ account, session: sessionRow }),
  );

const call = (path: string, init: RequestInit = {}) =>
  handler(new Request(`http://spotistats.test${path}`, init));

const request = (path: string) =>
  call(path, { headers: { authorization: "Bearer demo-token" } });

describe("session API", () => {
  it("returns the account, its connections and the flags", async () => {
    signedIn();
    identities.listByAccount.mockReturnValue(Effect.succeed([identity]));

    const response = await call("/api/session", {
      headers: { cookie: "theme=dark; ss_session=cookie-token" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      account: {
        id: account.id,
        displayName: account.displayName,
        avatarUrl: null,
        timezone: account.timezone,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      },
      identities: [
        {
          id: identity.id,
          service: "spotify",
          externalUserId: identity.externalUserId,
          displayName: identity.displayName,
          email: identity.email,
          avatarUrl: identity.avatarUrl,
          scopes: identity.scopes,
          status: identity.status,
          historySync: identity.historySync,
          historyConsentedAt: identity.historyConsentedAt,
          lastSyncAt: identity.lastSyncAt,
          lastError: identity.lastError,
          createdAt: identity.createdAt,
        },
      ],
      flags: flagDefaults,
    });
    // The handler reads the request's own cookie header, so a proxy or a test
    // can pass any header bag without rebuilding a Request.
    expect(session.resolve).toHaveBeenCalledOnce();
    expect(identities.listByAccount).toHaveBeenCalledWith(account.id);
  });

  it("never leaks token columns or the sync cursor", async () => {
    signedIn();
    identities.listByAccount.mockReturnValue(Effect.succeed([identity]));

    const response = await call("/api/session");
    const body = JSON.stringify(await response.json());

    expect(body).not.toContain("sealed-access-token");
    expect(body).not.toContain("sealed-refresh-token");
    expect(body).not.toContain("accessTokenEnc");
    expect(body).not.toContain("refreshTokenEnc");
    expect(body).not.toContain("syncCursor");
    expect(body).not.toContain(identity.syncCursor);
  });

  it("skips a connection whose service this build does not know", async () => {
    signedIn();
    identities.listByAccount.mockReturnValue(
      Effect.succeed([identity, { ...identity, id: "identity-2", service: "tidal" }]),
    );

    const response = await call("/api/session");

    expect(await response.json()).toEqual(
      expect.objectContaining({
        identities: [expect.objectContaining({ id: identity.id })],
      }),
    );
  });

  it("answers 401 when there is no live session", async () => {
    const response = await call("/api/session");

    expect(response.status).toBe(401);
    expect(identities.listByAccount).not.toHaveBeenCalled();
  });

  it("logs out by deleting the session and expiring the cookie", async () => {
    const token = "a".repeat(43);
    const response = await call("/api/session/logout", {
      method: "POST",
      headers: { cookie: `ss_session=${token}` },
    });

    expect(response.status).toBe(204);
    expect(session.destroy).toHaveBeenCalledWith(token);

    const cookie = response.headers.get("set-cookie") ?? "";

    expect(cookie).toContain("ss_session=");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=0/i);
  });

  it("clears the cookie even when the request has no session", async () => {
    const response = await call("/api/session/logout", { method: "POST" });

    expect(response.status).toBe(204);
    expect(session.destroy).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toContain("ss_session=");
  });
});

describe("weekly stats API gate", () => {
  it("returns 403 for history and detail when sync is disabled", async () => {
    tracking.weeklyAccess.mockReturnValue(
      Effect.succeed({ enabled: false, firstPlayedAtMs: 1 }),
    );

    const history = await request("/api/account/stats/weeks?tzOffset=0");
    const detail = await request(
      "/api/account/stats/weeks/2026-11-16?tzOffset=0",
    );

    expect(history.status).toBe(403);
    expect(detail.status).toBe(403);
    expect(tracking.weeklyHistory).not.toHaveBeenCalled();
    expect(tracking.weeklyInsights).not.toHaveBeenCalled();
  });

  it("keeps the access check side-effect free and serves enabled history", async () => {
    const response = await request("/api/account/stats/weeks?tzOffset=0&limit=12");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ weeks: [], hasMore: false });
    expect(tracking.weeklyAccess).toHaveBeenCalledWith("owner");
    expect(tracking.weeklyHistory).toHaveBeenCalledWith("owner", {
      tzOffset: 0,
      page: 1,
      limit: 12,
    });
  });

  it("serves the static access route before the week parameter route", async () => {
    const response = await request("/api/account/stats/weeks/access");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, firstPlayedAtMs: 1 });
    expect(tracking.weeklyAccess).toHaveBeenCalledWith("owner");
    expect(tracking.weeklyInsights).not.toHaveBeenCalled();
  });

  it.each(["0", "1.5", "1e308"])(
    "clamps invalid history page %s to the first page",
    async (page) => {
      const response = await request(
        `/api/account/stats/weeks?tzOffset=0&page=${page}`,
      );

      expect(response.status).toBe(200);
      expect(tracking.weeklyHistory).toHaveBeenCalledWith("owner", {
        tzOffset: 0,
        page: 1,
        limit: 12,
      });
    },
  );

  it("rejects invalid and future week bounds", async () => {
    const invalid = await request(
      "/api/account/stats/weeks/2026-11-17?tzOffset=0",
    );
    const future = await request(
      "/api/account/stats/weeks/2999-01-05?tzOffset=0",
    );

    expect(invalid.status).toBe(400);
    expect(future.status).toBe(400);
    expect(tracking.weeklyInsights).not.toHaveBeenCalled();
  });
});
