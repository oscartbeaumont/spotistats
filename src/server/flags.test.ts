import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Api, type Config, FeatureKey, ServiceId } from "~/api";

import { SessionGroupLive, withAccount } from "./api";
import { Accounts, type Account } from "./db/accounts";
import { Identities } from "./db/identities";
import type { Session as SessionRow } from "./db/sessions";
import {
  FLAG_DEFAULTS,
  FLAG_KEYS,
  Flags,
  type FlagsService,
  type FlagsSource,
  SERVICE_IDS,
  serviceFlagKey,
} from "./flags";
import { CAPABILITIES } from "./services/capabilities";
import { ConfigGroupLive } from "./handlers/config";
import { ConnectionsGroupLive } from "./handlers/connections";
import { MergeGroupLive } from "./handlers/merge";
import { ProfileGroupLive } from "./handlers/profiles";
import { ProfileService } from "./profiles";
import { StatsGroupLive } from "./handlers/stats";
import { ImportGroupLive } from "./imports/api";
import { SyncQueue } from "./sync/scheduler";
import { JobGroupLive } from "./jobs/api";
import { JobHubs } from "./jobs/hub";
import { Jobs } from "./jobs/jobs";
import { Session, type SessionResolution } from "./session";
import { UserStores } from "./userStore/client";
import type { UserStore } from "./userStore/UserStore";
import { TransferGroupTestLive } from "./handlers/testTransferGroup";
import { BackupGroupTestLive } from "./handlers/testBackupGroup";

/** These tests never call stats; the stub exists only to complete the layer. */
const userStores = Layer.succeed(UserStores, {
  forAccount: () => ({}) as DurableObjectStub<UserStore>,
});

type BooleanEvaluator = NonNullable<FlagsSource["FLAGS"]>;

/** The signed-in account a config request targets. */
const account: Account = {
  id: "account-1",
  displayName: "Oscar",
  avatarUrl: null,
  timezone: "UTC",
  createdAt: 1,
  updatedAt: 1,
  lastSeenAt: 1,
  deletedAt: null,
};

const sessionRow: SessionRow = {
  id: "hashed-token",
  accountId: account.id,
  createdAt: 1,
  expiresAt: 2,
  lastSeenAt: 1,
  userAgent: null,
};

/** A Flagship double whose answer is derived from the flag key. */
const fakeFlagship = (value: (key: string) => boolean): BooleanEvaluator => ({
  getBooleanValue: vi.fn(
    (key: string, _defaultValue: boolean, _context?: FlagshipEvaluationContext) =>
      Promise.resolve(value(key)),
  ),
});

/** Runs one request against a fresh `Flags` service, as the handlers do. */
const withFlags = <A>(
  source: FlagsSource,
  program: (flags: FlagsService) => Effect.Effect<A>,
  targetingKey?: string,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const flags = yield* Flags;

      return yield* program(flags);
    }).pipe(Effect.provide(Flags.layer(source, targetingKey))),
  );

const defaults = {
  services: SERVICE_IDS.reduce<Record<string, Config["services"][ServiceId]>>(
    (services, id) => {
      services[id] = {
        enabled: FLAG_DEFAULTS[serviceFlagKey(id)],
        capabilities: CAPABILITIES[id],
      };

      return services;
    },
    {},
  ),
  features: {
    "feature-transfers": false,
    "feature-public-profiles": false,
    "feature-file-imports": true,
  },
};

afterEach(() => vi.restoreAllMocks());

describe("flag keys", () => {
  it("has a default for every flag in the contract and nothing else", () => {
    expect(new Set(Object.keys(FLAG_DEFAULTS))).toEqual(new Set(FLAG_KEYS));
    expect([...FLAG_KEYS]).toEqual([
      ...ServiceId.literals.map(serviceFlagKey),
      ...FeatureKey.literals,
    ]);
  });
});

describe("defaults", () => {
  it("serves the documented defaults when no binding is provisioned", async () => {
    const snapshot = await withFlags({}, (flags) => flags.snapshot());

    expect(snapshot).toEqual(defaults);
    expect(snapshot.services.spotify.enabled).toBe(true);
    expect(snapshot.services.spotify.capabilities.library.playlists).toBe(
      "readwrite",
    );
    expect(snapshot.services["apple-music"].enabled).toBe(false);
    expect(snapshot.features["feature-file-imports"]).toBe(true);
  });

  it("treats a flag the binding has never seen as its default", async () => {
    const binding = fakeFlagship((key) => FLAG_DEFAULTS[key as keyof typeof FLAG_DEFAULTS] ?? false);

    const snapshot = await withFlags({ FLAGS: binding }, (flags) =>
      flags.snapshot(),
    );

    expect(snapshot).toEqual(defaults);
  });
});

describe("Flagship evaluation", () => {
  it("evaluates with the flag default and the request's targeting key", async () => {
    const binding = fakeFlagship(() => true);

    const snapshot = await withFlags(
      { FLAGS: binding },
      (flags) => flags.snapshot(),
      "account-42",
    );

    expect(snapshot.services.lastfm.enabled).toBe(true);
    expect(binding.getBooleanValue).toHaveBeenCalledWith(
      "service-lastfm",
      false,
      { targetingKey: "account-42" },
    );
    expect(binding.getBooleanValue).toHaveBeenCalledWith(
      "service-spotify",
      true,
      { targetingKey: "account-42" },
    );
  });

  it("targets the reserved anonymous key when there is no account", async () => {
    const binding = fakeFlagship(() => false);

    await withFlags({ FLAGS: binding }, (flags) =>
      flags.isEnabled("feature-public-profiles"),
    );

    expect(binding.getBooleanValue).toHaveBeenCalledWith(
      "feature-public-profiles",
      false,
      { targetingKey: "anonymous" },
    );
  });
});

describe("caching", () => {
  it("asks Flagship once per flag per request", async () => {
    const binding = fakeFlagship(() => true);
    const layer = Flags.layer({ FLAGS: binding });

    await Effect.runPromise(
      Effect.gen(function* () {
        const flags = yield* Flags;

        yield* flags.snapshot();
        yield* flags.snapshot();
        yield* flags.isEnabled("service-lastfm");
      }).pipe(Effect.provide(layer)),
    );

    expect(binding.getBooleanValue).toHaveBeenCalledTimes(FLAG_KEYS.length);
  });

  it("does not share a cached answer between requests", async () => {
    const binding = fakeFlagship(() => true);

    await withFlags({ FLAGS: binding }, (flags) =>
      flags.isEnabled("service-lastfm"),
    );
    await withFlags({ FLAGS: binding }, (flags) =>
      flags.isEnabled("service-lastfm"),
    );

    expect(binding.getBooleanValue).toHaveBeenCalledTimes(2);
  });
});

describe("FLAGS_OVERRIDE", () => {
  it("replaces Flagship for the keys it names", async () => {
    const binding = fakeFlagship(() => false);

    const snapshot = await withFlags(
      {
        FLAGS: binding,
        FLAGS_OVERRIDE: JSON.stringify({
          "service-lastfm": true,
          "service-spotify": false,
        }),
      },
      (flags) => flags.snapshot(),
    );

    expect(snapshot.services.lastfm.enabled).toBe(true);
    expect(snapshot.services.spotify.enabled).toBe(false);
    expect(binding.getBooleanValue).not.toHaveBeenCalledWith(
      "service-lastfm",
      expect.anything(),
      expect.anything(),
    );
    expect(binding.getBooleanValue).toHaveBeenCalledTimes(
      FLAG_KEYS.length - 2,
    );
  });

  it("still wins when the binding is missing", async () => {
    const snapshot = await withFlags(
      { FLAGS_OVERRIDE: JSON.stringify({ "feature-transfers": true }) },
      (flags) => flags.snapshot(),
    );

    expect(snapshot.features["feature-transfers"]).toBe(true);
    expect(snapshot.services.lastfm.enabled).toBe(false);
  });

  it("ignores entries that are not booleans", async () => {
    const snapshot = await withFlags(
      {
        FLAGS_OVERRIDE: JSON.stringify({
          "service-lastfm": "yes",
          "feature-transfers": true,
        }),
      },
      (flags) => flags.snapshot(),
    );

    expect(snapshot.services.lastfm.enabled).toBe(false);
    expect(snapshot.features["feature-transfers"]).toBe(true);
  });

  it("ignores an override that is not valid JSON", async () => {
    const snapshot = await withFlags(
      { FLAGS_OVERRIDE: "{not json" },
      (flags) => flags.snapshot(),
    );

    expect(snapshot).toEqual(defaults);
  });
});

describe("binding failures", () => {
  it("falls back to the defaults and warns once", async () => {
    const binding: BooleanEvaluator = {
      getBooleanValue: vi.fn(() =>
        Promise.reject(new Error("Flagship is unreachable")),
      ),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const snapshot = await withFlags({ FLAGS: binding }, (flags) =>
      flags.snapshot(),
    );

    expect(snapshot).toEqual(defaults);
    expect(warn).toHaveBeenCalledOnce();
    expect(binding.getBooleanValue).toHaveBeenCalledTimes(FLAG_KEYS.length);
  });

  it("caches the fallback for the rest of the request", async () => {
    const binding: BooleanEvaluator = {
      getBooleanValue: vi.fn(() => Promise.reject(new Error("down"))),
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const snapshot = await withFlags({ FLAGS: binding }, (flags) =>
      Effect.andThen(flags.snapshot(), flags.snapshot()),
    );

    expect(binding.getBooleanValue).toHaveBeenCalledTimes(FLAG_KEYS.length);
    expect(snapshot).toEqual(defaults);
  });
});

const handlerFor = (
  source: FlagsSource,
  resolved: SessionResolution | null = null,
) => {
  const apiLayer = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(ConfigGroupLive(source)),
    Layer.provide(SessionGroupLive(source)),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: "http://spotistats.test" })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
    ),
    // Config touches neither stats nor profiles; these only complete the Api
    // layer.
    Layer.provide(
      StatsGroupLive((request) =>
        withAccount(request, ({ account }) => Effect.succeed(account.id)),
      ).pipe(Layer.provide(userStores)),
    ),
    Layer.provide(
      ProfileGroupLive(source, (request) =>
        withAccount(request, ({ account }) => Effect.succeed(account.id)),
      ),
    ),
    Layer.provide(
      ConnectionsGroupLive(source, (request) =>
        withAccount(request, ({ account }) => Effect.succeed(account.id)),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Session, {
          resolve: () => Effect.succeed(resolved),
        }),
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

  const { dispose, handler } = HttpRouter.toWebHandler(apiLayer);

  return {
    dispose,
    request: (path: string) =>
      (handler as (request: Request) => Promise<Response>)(
        new Request(`http://spotistats.test${path}`),
      ),
  };
};

describe("GET /api/config", () => {
  it("serves every service and feature", async () => {
    const { dispose, request } = handlerFor({});

    try {
      const response = await request("/api/config");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(defaults);
    } finally {
      await dispose();
    }
  });

  it("re-evaluates Flagship on each request", async () => {
    const binding = fakeFlagship(() => true);
    const { dispose, request } = handlerFor({ FLAGS: binding });

    try {
      await request("/api/config");
      await request("/api/config");

      expect(binding.getBooleanValue).toHaveBeenCalledTimes(FLAG_KEYS.length * 2);
    } finally {
      await dispose();
    }
  });

  it("targets the signed-in account", async () => {
    const binding = fakeFlagship(() => true);
    const { dispose, request } = handlerFor({ FLAGS: binding }, {
      account,
      session: sessionRow,
    });

    try {
      await request("/api/config");

      expect(binding.getBooleanValue).toHaveBeenCalledWith(
        "feature-public-profiles",
        false,
        { targetingKey: account.id },
      );
    } finally {
      await dispose();
    }
  });

  it("falls back to the anonymous key without a session", async () => {
    const binding = fakeFlagship(() => true);
    const { dispose, request } = handlerFor({ FLAGS: binding });

    try {
      await request("/api/config");

      expect(binding.getBooleanValue).toHaveBeenCalledWith(
        "feature-public-profiles",
        false,
        { targetingKey: "anonymous" },
      );
    } finally {
      await dispose();
    }
  });
});
