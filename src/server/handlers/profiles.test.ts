import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Api, type ProfileView, UpstreamError } from "~/api";

import type { ClaimUsernameResult, ProfileServiceShape } from "../profiles";

import { AccountGroupLive, SessionGroupLive } from "../api";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { ProfileService } from "../profiles";
import { createRateLimiter, type RateLimiter } from "../rateLimit";
import { Session } from "../session";
import { Spotify } from "../spotify";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { ConfigGroupLive } from "./config";
import { ConnectionsGroupLive } from "./connections";
import { MergeGroupLive } from "./merge";
import { ProfileGroupLive, type ProfileAccountResolver } from "./profiles";
import { StatsGroupLive } from "./stats";
import { TransferGroupTestLive } from "./testTransferGroup";
import { BackupGroupTestLive } from "./testBackupGroup";

const view: ProfileView = {
  username: "melody",
  isPublic: true,
  showTotals: true,
  showTopArtists: true,
  showTopTracks: true,
  showAvatar: false,
  period: "30d",
  nextRenameAt: null,
};

/**
 * The mocks carry their signatures explicitly: `mockReturnValueOnce` then
 * accepts the error and other-outcome branches the narrow seed would reject.
 */
const service = {
  get: vi.fn(
    (): Effect.Effect<ProfileView, UpstreamError> => Effect.succeed(view),
  ),
  update: vi.fn(
    (): Effect.Effect<ProfileView, UpstreamError> => Effect.succeed(view),
  ),
  availability: vi.fn(
    (): Effect.Effect<{ readonly available: boolean; readonly reason: null }, UpstreamError> =>
      Effect.succeed({ available: true, reason: null }),
  ),
  claimUsername: vi.fn(
    (): Effect.Effect<ClaimUsernameResult, UpstreamError> =>
      Effect.succeed({ _tag: "claimed", profile: view, username: "melody" }),
  ),
  releaseName: vi.fn(() => Effect.void),
  releaseExpired: Effect.succeed(0),
  resolvePublic: vi.fn(() => Effect.succeed({ _tag: "not-found" as const })),
} satisfies ProfileServiceShape;

const userStores = Layer.succeed(UserStores, {
  forAccount: () => ({}) as DurableObjectStub<UserStore>,
});

const handlerFor = (
  source: { readonly FLAGS_OVERRIDE?: string },
  resolveAccount: ProfileAccountResolver = () => Effect.succeed("account-1"),
  limiter: RateLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 }),
) => {
  const apiLayer = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
    Layer.provide(ConfigGroupLive(source)),
    Layer.provide(SessionGroupLive(source)),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(
      StatsGroupLive(() => Effect.die("stats are not under test")).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(ProfileGroupLive(source, resolveAccount, limiter)),
    Layer.provide(ConnectionsGroupLive(source, resolveAccount)),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: "http://spotistats.test" })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProfileService, service),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        Layer.mock(Session, {}),
        Layer.mock(Identities, {}),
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

  return HttpRouter.toWebHandler(apiLayer);
};

let dispose: (() => Promise<void>) | null = null;
let request: (path: string, init?: RequestInit) => Promise<Response> = async () =>
  new Response();

const use = (
  source: { readonly FLAGS_OVERRIDE?: string } = {
    FLAGS_OVERRIDE: '{"feature-public-profiles":true}',
  },
  resolveAccount?: ProfileAccountResolver,
  limiter?: RateLimiter,
) => {
  const built = handlerFor(source, resolveAccount, limiter);

  dispose = built.dispose;
  request = (path, init) =>
    (built.handler as (request: Request) => Promise<Response>)(
      new Request(`http://spotistats.test${path}`, init),
    );
};

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4" },
  body: JSON.stringify(body),
});

afterEach(async () => {
  vi.clearAllMocks();
  await dispose?.();
  dispose = null;
});

describe("GET /api/profile", () => {
  it("returns the account's profile settings", async () => {
    use();

    const response = await request("/api/profile");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(view);
    expect(service.get).toHaveBeenCalledWith("account-1");
  });

  it("returns a typed 401 without a session", async () => {
    use(undefined, () => Effect.fail(new HttpApiError.Unauthorized({})));

    const response = await request("/api/profile");

    expect(response.status).toBe(401);
    expect(service.get).not.toHaveBeenCalled();
  });

  it("maps a repository failure to a 502", async () => {
    service.get.mockReturnValueOnce(
      Effect.fail(
        new UpstreamError({
          service: "database",
          message: "Failed to read the profile",
          status: null,
        }),
      ),
    );
    use();

    const response = await request("/api/profile");

    expect(response.status).toBe(502);
  });
});

describe("PUT /api/profile", () => {
  it("passes only the fields in the body through", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { isPublic: true, period: "1y" }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      isPublic: true,
      period: "1y",
    });
  });

  it("rejects a period outside the contract", async () => {
    use();

    const response = await request("/api/profile", json("PUT", { period: "2y" }));

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });
});

describe("POST /api/profile/username", () => {
  it("returns the profile after claiming", async () => {
    use();

    const response = await request(
      "/api/profile/username",
      json("POST", { username: "melody" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(view);
    expect(service.claimUsername).toHaveBeenCalledWith("account-1", "melody");
  });

  it("reports an invalid name as a 400 with its reason", async () => {
    service.claimUsername.mockReturnValueOnce(
      Effect.succeed({ _tag: "invalid" as const, reason: "reserved" as const }),
    );
    use();

    const response = await request(
      "/api/profile/username",
      json("POST", { username: "oscar" }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("reserved");
  });

  it("reports a taken name as a 409", async () => {
    service.claimUsername.mockReturnValueOnce(
      Effect.succeed({ _tag: "taken" as const }),
    );
    use();

    const response = await request(
      "/api/profile/username",
      json("POST", { username: "melody" }),
    );

    expect(response.status).toBe(409);
  });

  it("reports the cooldown as a 429 with the retry time", async () => {
    service.claimUsername.mockReturnValueOnce(
      Effect.succeed({ _tag: "cooldown" as const, retryAt: 999_000 }),
    );
    use();

    const response = await request(
      "/api/profile/username",
      json("POST", { username: "melody_2" }),
    );

    expect(response.status).toBe(429);
    expect(await response.text()).toContain("999000");
  });

  it("404s while public profiles are off", async () => {
    use({ FLAGS_OVERRIDE: '{"feature-public-profiles":false}' });

    const response = await request(
      "/api/profile/username",
      json("POST", { username: "melody" }),
    );

    expect(response.status).toBe(404);
    expect(service.claimUsername).not.toHaveBeenCalled();
  });
});

describe("GET /api/usernames/:name/available", () => {
  it("returns the service's answer", async () => {
    use();

    const response = await request("/api/usernames/melody/available");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ available: true, reason: null });
    expect(service.availability).toHaveBeenCalledWith("melody");
  });

  it("404s while public profiles are off", async () => {
    use({ FLAGS_OVERRIDE: '{"feature-public-profiles":false}' });

    const response = await request("/api/usernames/melody/available");

    expect(response.status).toBe(404);
    expect(service.availability).not.toHaveBeenCalled();
  });

  it("limits one address to 20 checks a minute", async () => {
    use(
      { FLAGS_OVERRIDE: '{"feature-public-profiles":true}' },
      undefined,
      createRateLimiter({ limit: 20, windowMs: 60_000 }),
    );

    for (let index = 0; index < 20; index += 1) {
      expect((await request("/api/usernames/melody/available")).status).toBe(200);
    }

    const refused = await request("/api/usernames/melody/available");

    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain("retryAfterMs");
  });
});