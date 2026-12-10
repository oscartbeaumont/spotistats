import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Api, type ProfileView, UpstreamError } from "~/api";

import type { ClaimUsernameResult, ProfileServiceShape } from "../profiles";

import { SessionGroupLive } from "../api";
import { Accounts } from "../db/accounts";
import { Identities, type Identity } from "../db/identities";
import type { Job } from "../db/jobs";
import { Sessions } from "../db/sessions";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { ProfileService } from "../profiles";
import { createRateLimiter, type RateLimiter } from "../rateLimit";
import { Session } from "../session";
import { SyncQueue } from "../sync/scheduler";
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
  avatarService: null,
  period: "30d",
  periods: ["30d"],
  marketingEmails: true,
  contactEmail: null,
  contactEmailVerified: false,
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
  unsetUsername: vi.fn(
    (): Effect.Effect<ProfileView, UpstreamError> =>
      Effect.succeed({ ...view, username: null, isPublic: false }),
  ),
  clearSummaryVersion: vi.fn(() => Effect.void),
  releaseName: vi.fn(() => Effect.void),
  releaseExpired: Effect.succeed(0),
  resolvePublic: vi.fn(() => Effect.succeed({ _tag: "not-found" as const })),
} satisfies ProfileServiceShape;

/** The deletion path's collaborators, shared by every built handler. */
const deletion = {
  deleteAll: vi.fn(async (): Promise<void> => undefined),
  clearHistory: vi.fn(async (): Promise<void> => undefined),
  removeByAccount: vi.fn(
    (): Effect.Effect<number, UpstreamError> => Effect.succeed(2),
  ),
  listByAccount: vi.fn(
    (): Effect.Effect<ReadonlyArray<Identity>, UpstreamError> => Effect.succeed([]),
  ),
  remove: vi.fn((): Effect.Effect<boolean, UpstreamError> => Effect.succeed(true)),
  softDelete: vi.fn(
    (): Effect.Effect<boolean, UpstreamError> => Effect.succeed(true),
  ),
  list: vi.fn(
    (): Effect.Effect<ReadonlyArray<Job>, UpstreamError> => Effect.succeed([]),
  ),
  cancel: vi.fn(
    (job: Job): Effect.Effect<Job, UpstreamError> => Effect.succeed(job),
  ),
};

const userStores = Layer.succeed(UserStores, {
  forAccount: () =>
    // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
    ({
      deleteAll: deletion.deleteAll,
      clearHistory: deletion.clearHistory,
    }) as unknown as DurableObjectStub<UserStore>,
});

const handlerFor = (
  source: { readonly FLAGS_OVERRIDE?: string },
  resolveAccount: ProfileAccountResolver = () => Effect.succeed("account-1"),
  limiter: RateLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 }),
) => {
  const apiLayer = HttpApiBuilder.layer(Api).pipe(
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
        Layer.mock(Session, {}),
        Layer.mock(Identities, {
          listByAccount: deletion.listByAccount,
          remove: deletion.remove,
        }),
        Layer.mock(Sessions, { removeByAccount: deletion.removeByAccount }),
        Layer.mock(Jobs, {
          list: deletion.list,
          cancel: deletion.cancel,
        }),
        Layer.mock(Accounts, { softDelete: deletion.softDelete }),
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

  it("passes the chosen avatar service and its clearing through", async () => {
    use();

    const chosen = await request(
      "/api/profile",
      json("PUT", { avatarService: "spotify" }),
    );

    expect(chosen.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      avatarService: "spotify",
    });

    const cleared = await request(
      "/api/profile",
      json("PUT", { avatarService: null }),
    );

    expect(cleared.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      avatarService: null,
    });
  });

  it("passes the marketing email switch through", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { marketingEmails: false }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      marketingEmails: false,
    });
  });

  it("verifies a contact email that a linked identity proved", async () => {
    deletion.listByAccount.mockReturnValueOnce(
      Effect.succeed([
        {
          ...row("verified"),
          email: "Oscar@Example.com",
          emailVerified: true,
        },
      ]),
    );
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { contactEmail: "  oscar@example.com " }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      contactEmail: "oscar@example.com",
      contactEmailVerified: true,
    });
  });

  it("keeps an unlinked custom address unverified", async () => {
    deletion.listByAccount.mockReturnValueOnce(
      Effect.succeed([
        {
          ...row("other"),
          email: "other@example.com",
          emailVerified: true,
        },
      ]),
    );
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { contactEmail: "custom@example.com" }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      contactEmail: "custom@example.com",
      contactEmailVerified: false,
    });
  });

  it("ignores a client-supplied verified flag", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", {
        contactEmail: "custom@example.com",
        contactEmailVerified: true,
      }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      contactEmail: "custom@example.com",
      contactEmailVerified: false,
    });
  });

  it("clears the contact email without reading identities", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { contactEmail: "" }),
    );

    expect(response.status).toBe(200);
    expect(deletion.listByAccount).not.toHaveBeenCalled();
    expect(service.update).toHaveBeenCalledWith("account-1", {
      contactEmail: null,
      contactEmailVerified: false,
    });
  });

  it("rejects an obviously invalid contact email", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { contactEmail: "not-an-email" }),
    );

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });

  it("rejects a period outside the contract", async () => {
    use();

    const response = await request("/api/profile", json("PUT", { period: "2y" }));

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });

  it("passes the published periods through", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { periods: ["30d", "all"] }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      periods: ["30d", "all"],
    });
  });

  it("rejects an empty period list", async () => {
    use();

    const response = await request("/api/profile", json("PUT", { periods: [] }));

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });

  it("rejects duplicate periods", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { periods: ["30d", "30d"] }),
    );

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });

  it("rejects an unknown period in the list", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { periods: ["30d", "2y"] }),
    );

    expect(response.status).toBe(400);
    expect(service.update).not.toHaveBeenCalled();
  });

  it("saves the display name trimmed with the rest of the settings", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { displayName: "  Dana Lopez ", period: "1y" }),
    );

    expect(response.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith("account-1", {
      displayName: "Dana Lopez",
      period: "1y",
    });
  });

  it("rejects a display name that is only spaces", async () => {
    use();

    const response = await request(
      "/api/profile",
      json("PUT", { displayName: "   " }),
    );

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

describe("DELETE /api/profile/username", () => {
  it("returns the profile after releasing the name", async () => {
    use();

    const response = await request("/api/profile/username", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ username: null, isPublic: false });
    expect(service.unsetUsername).toHaveBeenCalledWith("account-1");
  });

  it("404s while public profiles are off", async () => {
    use({ FLAGS_OVERRIDE: '{"feature-public-profiles":false}' });

    const response = await request("/api/profile/username", {
      method: "DELETE",
    });

    expect(response.status).toBe(404);
    expect(service.unsetUsername).not.toHaveBeenCalled();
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
const row = (id: string): Identity => ({
  id,
  accountId: "account-1",
  service: "spotify",
  externalUserId: `external-${id}`,
  displayName: null,
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "",
  accessTokenEnc: "sealed",
  accessExpiresAt: null,
  refreshTokenEnc: "sealed",
  status: "active",
  historySync: "on",
  historyConsentedAt: null,
  syncCursor: null,
  nextSyncAfter: 0,
  lastSyncAt: null,
  lastError: null,
  createdAt: 0,
  updatedAt: 0,
});

describe("DELETE /api/account", () => {

  it("refuses unless the typed confirmation matches", async () => {
    use();

    const response = await request("/api/account?confirm=nope", {
      method: "DELETE",
    });

    expect(response.status).toBe(400);
    expect(deletion.deleteAll).not.toHaveBeenCalled();
    expect(service.releaseName).not.toHaveBeenCalled();
  });

  it("accepts 'delete' for an account with no username", async () => {
    service.get.mockReturnValueOnce(Effect.succeed({ ...view, username: null }));
    use();

    const response = await request("/api/account?confirm=delete", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
  });

  it("accepts 'delete' even when the account has a username", async () => {
    use();

    const response = await request("/api/account?confirm=DELETE", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(deletion.deleteAll).toHaveBeenCalledTimes(1);
    expect(service.releaseName).toHaveBeenCalledWith("account-1");
  });

  it("deletes history and connections, ends sessions and holds the name", async () => {
    deletion.listByAccount.mockReturnValueOnce(
      Effect.succeed([row("identity-1"), row("identity-2")]),
    );
    use();

    const response = await request("/api/account?confirm=MELODY", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(deletion.deleteAll).toHaveBeenCalledTimes(1);
    expect(service.releaseName).toHaveBeenCalledWith("account-1");
    expect(deletion.removeByAccount).toHaveBeenCalledWith("account-1");
    expect(deletion.remove).toHaveBeenCalledWith("identity-1");
    expect(deletion.remove).toHaveBeenCalledWith("identity-2");
    expect(deletion.softDelete).toHaveBeenCalledWith(
      "account-1",
      expect.any(Number),
    );
    expect(response.headers.get("set-cookie") ?? "").toContain("ss_session=");
  });

  it("cancels running jobs before deleting their history", async () => {
    const running: Job = {
      id: "job-1",
      accountId: "account-1",
      kind: "transfer",
      status: "running",
      paramsJson: "{}",
      progressJson: null,
      resultJson: null,
      error: null,
      workflowInstanceId: "job-1",
      resultSeen: false,
      createdAt: 0,
      updatedAt: 0,
      finishedAt: null,
    };

    deletion.list.mockReturnValueOnce(Effect.succeed([running]));
    use();

    const response = await request("/api/account?confirm=delete", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(deletion.cancel).toHaveBeenCalledWith(running);
    expect(
      deletion.cancel.mock.invocationCallOrder[0],
    ).toBeLessThan(deletion.deleteAll.mock.invocationCallOrder[0] ?? 0);
  });

  it("stops before touching the account when the history cannot be deleted", async () => {
    deletion.deleteAll.mockRejectedValueOnce(new Error("store offline"));
    use();

    const response = await request("/api/account?confirm=melody", {
      method: "DELETE",
    });

    expect(response.status).toBe(502);
    expect(service.releaseName).not.toHaveBeenCalled();
    expect(deletion.softDelete).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/account/data", () => {
  it("clears the history and keeps the account, sessions and connections", async () => {
    use();

    const response = await request("/api/account/data", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cleared: true });
    expect(deletion.clearHistory).toHaveBeenCalledTimes(1);
    expect(service.clearSummaryVersion).toHaveBeenCalledWith("account-1");
    expect(deletion.deleteAll).not.toHaveBeenCalled();
    expect(deletion.removeByAccount).not.toHaveBeenCalled();
    expect(deletion.remove).not.toHaveBeenCalled();
    expect(deletion.softDelete).not.toHaveBeenCalled();
    expect(service.releaseName).not.toHaveBeenCalled();
  });

  it("cancels active jobs before clearing so they cannot write it back", async () => {
    const running: Job = {
      id: "job-1",
      accountId: "account-1",
      kind: "transfer",
      status: "running",
      paramsJson: "{}",
      progressJson: null,
      resultJson: null,
      error: null,
      workflowInstanceId: "job-1",
      resultSeen: false,
      createdAt: 0,
      updatedAt: 0,
      finishedAt: null,
    };

    deletion.list.mockReturnValueOnce(Effect.succeed([running]));
    use();

    const response = await request("/api/account/data", {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(deletion.cancel).toHaveBeenCalledWith(running);
    expect(
      deletion.cancel.mock.invocationCallOrder[0],
    ).toBeLessThan(deletion.clearHistory.mock.invocationCallOrder[0] ?? 0);
  });

  it("returns a typed 401 without a session", async () => {
    use(undefined, () => Effect.fail(new HttpApiError.Unauthorized({})));

    const response = await request("/api/account/data", {
      method: "DELETE",
    });

    expect(response.status).toBe(401);
    expect(deletion.clearHistory).not.toHaveBeenCalled();
  });

  it("maps a store failure to a 502", async () => {
    deletion.clearHistory.mockRejectedValueOnce(new Error("store offline"));
    use();

    const response = await request("/api/account/data", {
      method: "DELETE",
    });

    expect(response.status).toBe(502);
    expect(service.clearSummaryVersion).not.toHaveBeenCalled();
  });
});
