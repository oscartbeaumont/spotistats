import { createHash } from "node:crypto";

import { D1Client } from "@effect/sql-d1";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Api } from "~/api";
import type { JobItem, JobItemInput } from "~/api/jobs";
import { initialJobSnapshot } from "~/lib/jobs";

import { AccountGroupLive, SessionGroupLive } from "../api";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Sessions } from "../db/sessions";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import type { Env } from "../env";
import { ConfigGroupLive } from "./config";
import { ConnectionsGroupLive } from "./connections";
import { MergeGroupLive } from "./merge";
import { ProfileGroupLive } from "./profiles";
import { StatsGroupLive } from "./stats";
import { ProfileService } from "../profiles";
import { Session } from "../session";
import { Spotify } from "../spotify";
import { SqliteD1 } from "../sqliteD1";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs, type JobHubStub } from "../jobs/hub";
import { JobsLive } from "../jobs/jobs";
import { JobWorkflows, type JobWorkflowsShape } from "../jobs/workflows";
import type { TrackRef } from "../services/model";
import { TransferGroupLive } from "./transfers";
import { BackupGroupTestLive } from "./testBackupGroup";

const origin = "http://spotistats.test";
const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const sessionId = createHash("sha256").update(token).digest("hex");

const flags = (overrides: Record<string, boolean> = {}) =>
  JSON.stringify({
    "feature-transfers": true,
    "service-spotify": true,
    "service-soundcloud": true,
    "service-youtube-music": false,
    "service-lastfm": false,
    ...overrides,
  });

let hubItems: JobItem[] = [];
let putRows: JobItemInput[] = [];
let sentEvents: unknown[] = [];

const hub: JobHubStub = {
  publish: async () => ({
    kind: "published",
    snapshot: initialJobSnapshot(0),
    syncError: null,
  }),
  snapshot: async () => initialJobSnapshot(0),
  putItemRows: async (items) => {
    putRows.push(...items);

    return { inserted: items.length };
  },
  delete: async () => {},
  items: async (query) => {
    const matching = hubItems.filter(
      (item) => query.status === null || item.status === query.status,
    );
    const cursor = query.cursor ?? 0;
    const page = matching.filter((item) => item.id > cursor).slice(0, query.limit);
    const last = page.at(-1);

    return {
      items: page,
      nextCursor:
        page.length === query.limit && last !== undefined ? last.id : null,
      total: matching.length,
    };
  },
  fetch: async () => new Response(null, { status: 101 }),
};

const workflows: JobWorkflowsShape = {
  start: () => Effect.void,
  terminate: () => Effect.void,
};

let test: TestDatabase;
let disposed: (() => Promise<void>) | undefined;
let request: (path: string, init?: RequestInit) => Promise<Response>;
let env: Env;

const limiter = {
  idFromName: (name: string) => ({ name, toString: () => name }),
  get: () => ({
    acquire: async () => ({ kind: "granted", grantedAtMs: 0 }),
    report429: async () => ({ kind: "reported" }),
  }),
};

const makeEnv = (overrides: string): Env =>
  // The stub supplies only the bindings these routes read.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial Worker binding set is enough for the route
  ({
    PUBLIC_ORIGIN: origin,
    FLAGS_OVERRIDE: overrides,
    SPOTIFY_CLIENT_ID: "client-id",
    SPOTIFY_CLIENT_SECRET: "client-secret",
    LASTFM_API_KEY: "lastfm-key",
    LASTFM_SHARED_SECRET: "lastfm-secret",
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret",
    SOUNDCLOUD_CLIENT_ID: "soundcloud-id",
    SOUNDCLOUD_CLIENT_SECRET: "soundcloud-secret",
    UPSTREAM_LIMITER: limiter,
    FILES: { get: async () => null, put: async () => undefined },
    TRANSFER: {
      get: async () => ({
        sendEvent: async (event: unknown) => {
          sentEvents.push(event);
        },
      }),
    },
  }) as unknown as Env;

const identity = (id: string, service: string, scopes: string): void => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO identities
        (id, account_id, service, external_user_id, scopes, status, history_sync,
         next_sync_after, created_at, updated_at)
       VALUES (?, 'account-1', ?, ?, ?, 'active', 'off', 0, ?, ?)`,
    )
    .run(id, service, `${service}-user`, scopes, now, now);
};

const jobRow = (
  id: string,
  accountId: string,
  status: string,
  params: unknown,
  result: unknown = null,
): void => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO jobs
        (id, account_id, kind, status, params_json, result_json, result_seen,
         created_at, updated_at, finished_at)
       VALUES (?, ?, 'transfer', ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      id,
      accountId,
      status,
      JSON.stringify(params),
      result === null ? null : JSON.stringify(result),
      now,
      now,
      status === "succeeded" || status === "failed" ? now : null,
    );
};

const signedIn = (init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    "Content-Type": "application/json",
    Origin: origin,
    Cookie: `ss_session=${token}`,
    ...init.headers,
  },
});

const reviewParams = {
  source: { type: "service", service: "soundcloud" },
  target: "spotify",
  items: {
    playlists: [] as string[],
    likedTracks: true,
    savedAlbums: false,
    followedArtists: false,
  },
  autoAccept: false,
};

const targetTrack = (id: string): TrackRef => ({
  service: "spotify",
  id,
  title: `Track ${id}`,
  artists: ["The Artist"],
});

const sourceTrack = (id: string): TrackRef => ({
  service: "soundcloud",
  id,
  title: `Track ${id}`,
  artists: ["The Artist"],
});

const reviewItem = (
  id: number,
  itemKey: string,
  status: "review" | "missing",
  candidates: readonly TrackRef[] = [],
): JobItem => ({
  id,
  itemKey,
  status,
  source: {
    itemKey: "liked-tracks",
    kind: "liked-tracks",
    track: sourceTrack(String(id)),
    addedAt: null,
  },
  chosen: candidates[0] ?? null,
  candidates: [...candidates],
});

const transferBody = (
  overrides: {
    readonly target?: string;
    readonly source?:
      | { readonly type: "service"; readonly service: string }
      | { readonly type: "archive"; readonly uploadId: string };
    readonly retryOf?: string;
    readonly items?: {
      readonly playlists: readonly string[] | "all";
      readonly likedTracks: boolean;
      readonly savedAlbums: boolean;
      readonly followedArtists: boolean;
    };
  } = {},
) =>
  JSON.stringify({
    source: { type: "service", service: "soundcloud" },
    target: "spotify",
    items: {
      playlists: "all",
      likedTracks: false,
      savedAlbums: false,
      followedArtists: false,
    },
    autoAccept: true,
    ...overrides,
  });

beforeEach(async () => {
  test = createTestDatabase();
  env = makeEnv(flags());
  hubItems = [];
  putRows = [];
  sentEvents = [];

  const now = Date.now();

  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'UTC', ?, ?, ?), ('account-2', 'Someone', 'UTC', ?, ?, ?)",
    )
    .run(now, now, now, now, now, now);
  test.database
    .prepare(
      "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at) VALUES (?, 'account-1', ?, ?, ?)",
    )
    .run(sessionId, now, now + 86_400_000, now);

  identity("identity-soundcloud", "soundcloud", "");
  identity(
    "identity-spotify",
    "spotify",
    "user-read-email playlist-modify-private playlist-modify-public user-library-modify user-follow-modify ugc-image-upload",
  );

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
  const userStores = Layer.succeed(UserStores, {
    forAccount: () => ({}) as DurableObjectStub<UserStore>,
  });

  const api = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(
      StatsGroupLive(() => Effect.succeed("account-1")).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(ProfileGroupLive({}, () => Effect.succeed("account-1"))),
    Layer.provide(ConnectionsGroupLive({}, () => Effect.succeed("account-1"))),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: origin })),
    Layer.provide(
      MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-token-encryption-key" }),
    ),
    Layer.provide(ImportGroupLive({ FLAGS_OVERRIDE: flags() })),
    Layer.provide(TransferGroupLive(env)),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
        jobs,
        Layer.succeed(JobHubs, { forJob: () => hub }),
        database,
        session,
        userStores,
        Identities.layer.pipe(Layer.provide(database)),
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  const handler = HttpRouter.toWebHandler(api);
  const web = handler.handler as (request: Request) => Promise<Response>;

  disposed = handler.dispose;
  request = (path, init = {}) => web(new Request(`${origin}${path}`, init));
});

afterEach(async () => {
  await disposed?.();
  test.close();
});

describe("the transfers API", () => {
  it("starts a transfer for a connected source and target", async () => {
    const response = await request(
      "/api/transfers",
      signedIn({ method: "POST", body: transferBody() }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ kind: "transfer", status: "queued" });
  });

  it("creates a restore job for an archive source", async () => {
    const response = await request(
      "/api/transfers",
      signedIn({
        method: "POST",
        body: transferBody({
          source: { type: "archive", uploadId: "upload-1" },
        }),
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ kind: "restore", status: "queued" });
  });

  it("hides the route when the transfer feature is off", async () => {
    Object.assign(env, {
      FLAGS_OVERRIDE: flags({ "feature-transfers": false }),
    });

    const response = await request(
      "/api/transfers",
      signedIn({ method: "POST", body: transferBody() }),
    );

    expect(response.status).toBe(404);
  });

  it("refuses a mutable request from another origin", async () => {
    const response = await request("/api/transfers", {
      method: "POST",
      body: transferBody(),
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        Cookie: `ss_session=${token}`,
      },
    });

    expect(response.status).toBe(403);
  });

  it("rejects saved albums for a target that cannot hold them", async () => {
    Object.assign(env, {
      FLAGS_OVERRIDE: flags({ "service-youtube-music": true }),
    });
    identity(
      "identity-youtube",
      "youtube-music",
      "https://www.googleapis.com/auth/youtube",
    );

    const response = await request(
      "/api/transfers",
      signedIn({
        method: "POST",
        body: transferBody({
          target: "youtube-music",
          items: {
            playlists: [],
            likedTracks: false,
            savedAlbums: true,
            followedArtists: false,
          },
        }),
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toMatchObject({
      _tag: "ServiceNotSupported",
      service: "youtube-music",
      capability: "saved albums",
    });
  });

  it("accepts Last.fm as a liked-songs target without a catalog", async () => {
    Object.assign(env, {
      FLAGS_OVERRIDE: flags({ "service-lastfm": true }),
    });
    identity("identity-lastfm", "lastfm", "");

    const response = await request(
      "/api/transfers",
      signedIn({
        method: "POST",
        body: transferBody({
          target: "lastfm",
          items: {
            playlists: [],
            likedTracks: true,
            savedAlbums: false,
            followedArtists: false,
          },
        }),
      }),
    );

    expect(response.status).toBe(200);
  });

  it("releases a fully decided review and sends its decisions", async () => {
    jobRow("job-review", "account-1", "needs_review", reviewParams);
    hubItems = [
      reviewItem(1, "liked-tracks#0", "review", [targetTrack("candidate-1")]),
      reviewItem(2, "liked-tracks#1", "missing"),
    ];

    const response = await request(
      "/api/jobs/job-review/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [
            {
              itemKey: "liked-tracks#0",
              decision: { choose: "candidate-1" },
            },
            { itemKey: "liked-tracks#1", decision: { skip: true } },
          ],
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(putRows.map((row) => [row.itemKey, row.status])).toEqual([
      ["liked-tracks#0", "matched"],
      ["liked-tracks#1", "skipped"],
    ]);
    expect(sentEvents).toEqual([
      {
        type: "review-submitted",
        payload: {
          decisions: [
            {
              itemKey: "liked-tracks#0",
              decision: { choose: "candidate-1" },
            },
            { itemKey: "liked-tracks#1", decision: { skip: true } },
          ],
        },
      },
    ]);
  });

  it("rejects a review that leaves a row undecided", async () => {
    jobRow("job-review-2", "account-1", "needs_review", reviewParams);
    hubItems = [
      reviewItem(1, "liked-tracks#0", "review", [targetTrack("candidate-1")]),
      reviewItem(2, "liked-tracks#1", "missing"),
    ];

    const response = await request(
      "/api/jobs/job-review-2/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [
            {
              itemKey: "liked-tracks#0",
              decision: { choose: "candidate-1" },
            },
          ],
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(putRows).toEqual([]);
    expect(sentEvents).toEqual([]);
  });

  it("rejects a chosen track that is not one of the row's candidates", async () => {
    jobRow("job-review-3", "account-1", "needs_review", reviewParams);
    hubItems = [
      reviewItem(1, "liked-tracks#0", "review", [targetTrack("candidate-1")]),
    ];

    const response = await request(
      "/api/jobs/job-review-3/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [
            {
              itemKey: "liked-tracks#0",
              decision: { choose: "somebody-elses-id" },
            },
          ],
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(sentEvents).toEqual([]);
  });

  it("rejects a manual track from another service", async () => {
    jobRow("job-review-4", "account-1", "needs_review", reviewParams);
    hubItems = [
      reviewItem(1, "liked-tracks#0", "review", [targetTrack("candidate-1")]),
    ];

    const response = await request(
      "/api/jobs/job-review-4/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [
            {
              itemKey: "liked-tracks#0",
              decision: { manual: sourceTrack("manual-1") },
            },
          ],
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(sentEvents).toEqual([]);
  });

  it("refuses a review for a job that is not waiting", async () => {
    jobRow("job-review-5", "account-1", "running", reviewParams);

    const response = await request(
      "/api/jobs/job-review-5/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [{ itemKey: "x", decision: { skip: true } }],
        }),
      }),
    );

    expect(response.status).toBe(409);
    expect(sentEvents).toEqual([]);
  });

  it("answers another account's review as 404", async () => {
    jobRow("job-review-6", "account-2", "needs_review", reviewParams);

    const response = await request(
      "/api/jobs/job-review-6/review",
      signedIn({
        method: "POST",
        body: JSON.stringify({
          decisions: [{ itemKey: "x", decision: { skip: true } }],
        }),
      }),
    );

    expect(response.status).toBe(404);
    expect(sentEvents).toEqual([]);
  });

  it("rejects a retry aimed at a different target", async () => {
    Object.assign(env, {
      FLAGS_OVERRIDE: flags({ "service-youtube-music": true }),
    });
    identity(
      "identity-youtube",
      "youtube-music",
      "https://www.googleapis.com/auth/youtube",
    );
    jobRow("job-old", "account-1", "failed", {
      source: { type: "service", service: "soundcloud" },
      target: "spotify",
      items: {
        playlists: "all",
        likedTracks: false,
        savedAlbums: false,
        followedArtists: false,
      },
      autoAccept: true,
    });

    const response = await request(
      "/api/transfers",
      signedIn({
        method: "POST",
        body: transferBody({
          target: "youtube-music",
          retryOf: "job-old",
        }),
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ _tag: "TransferInvalid" });
  });

  it("asks for the target's write scopes before starting", async () => {
    test.database
      .prepare("UPDATE identities SET scopes = '' WHERE id = 'identity-spotify'")
      .run();

    const response = await request(
      "/api/transfers",
      signedIn({ method: "POST", body: transferBody() }),
    );
    const body = await response.json<{ readonly scopes: readonly string[] }>();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ _tag: "ServiceScopeMissing" });
    expect(body.scopes).toContain("playlist-modify-private");
  });
});