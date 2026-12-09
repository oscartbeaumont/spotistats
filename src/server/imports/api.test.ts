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
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Sessions } from "../db/sessions";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { ConfigGroupLive } from "../handlers/config";
import { ConnectionsGroupLive } from "../handlers/connections";
import { MergeGroupLive } from "../handlers/merge";
import { ProfileGroupLive } from "../handlers/profiles";
import { StatsGroupLive } from "../handlers/stats";
import { ProfileService } from "../profiles";
import { Session } from "../session";
import { Spotify } from "../spotify";
import { SqliteD1 } from "../sqliteD1";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
import type { IngestBatch } from "../userStore/ingest";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { ImportGroupLive } from "./api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs, type JobHubStub } from "../jobs/hub";
import { JobsLive } from "../jobs/jobs";
import { JobWorkflows, type JobWorkflowsShape } from "../jobs/workflows";
import { TransferGroupTestLive } from "../handlers/testTransferGroup";
import { BackupGroupTestLive } from "../handlers/testBackupGroup";

const origin = "http://spotistats.test";
const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const sessionId = createHash("sha256").update(token).digest("hex");

const play = {
  track: {
    service: "spotify",
    id: "track-1",
    title: "Midnight City",
    artists: ["M83"],
  },
  playedAtMs: 1_700_000_000_000,
  msPlayed: 210_000,
  precision: "exact",
  sourcePlayId: "play-1",
};

let test: TestDatabase;
let events: JobEvent[];
let ingestCalls: IngestBatch[];
let started: { readonly kind: string; readonly instanceId: string }[];
let dispose: (() => Promise<void>) | undefined;
let request: (path: string, init?: RequestInit) => Promise<Response>;

const hub: JobHubStub = {
  publish: async (event) => {
    events.push(event);
    return {
      kind: "published",
      snapshot: initialJobSnapshot(0),
      syncError: null,
    };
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

const jobRow = (
  id: string,
  accountId: string,
  status = "running",
  params = '{"kind":"spotify-extended"}',
  kind = "import",
) => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO jobs
        (id, account_id, kind, status, params_json, result_seen, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(id, accountId, kind, status, params, now, now);
};

/** Links a Last.fm connection without going through the OAuth routes. */
const lastfmIdentity = (id: string, accountId: string) => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO identities
        (id, account_id, service, external_user_id, display_name, status, history_sync, next_sync_after, created_at, updated_at)
       VALUES (?, ?, 'lastfm', 'ada', 'ada', 'active', 'off', 0, ?, ?)`,
    )
    .run(id, accountId, now, now);
};

const signedIn = (init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    ...init.headers,
    Cookie: `ss_session=${token}`,
  },
});

const post = (path: string, body: unknown, init: RequestInit = {}) =>
  request(
    path,
    signedIn({
      ...init,
      method: "POST",
      headers: { "Content-Type": "application/json", ...init.headers },
      body: JSON.stringify(body),
    }),
  );

const build = async (featureFileImports: boolean, lastfmEnabled = true) => {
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
    forAccount: () =>
      // oxlint-disable-next-line quality/no-chained-type-assertions -- a platform stub carries a brand the double cannot provide
      ({
        ingest: async (batch: IngestBatch) => {
          ingestCalls.push(batch);

          return {
            inserted: batch.plays.length,
            duplicates: 0,
            skipped: 0,
          };
        },
      }) as unknown as DurableObjectStub<UserStore>,
  });

  const api = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(
      StatsGroupLive(() => Effect.succeed("account-1")).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(
      ProfileGroupLive({}, () => Effect.succeed("account-1")),
    ),
    Layer.provide(
      ConnectionsGroupLive({}, () => Effect.succeed("account-1")),
    ),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: origin })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({
        FLAGS_OVERRIDE: JSON.stringify({
          "feature-file-imports": featureFileImports,
          "service-lastfm": lastfmEnabled,
        }),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        // The Last.fm backfill route reads the account's connections, so the
        // repository is real here rather than a mock.
        Identities.layer.pipe(Layer.provide(database)),
        Accounts.layer.pipe(Layer.provide(database)),
        Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
        jobs,
        database,
        session,
        userStores,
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
  ingestCalls = [];
  started = [];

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

  const built = await build(true);

  dispose = built.dispose;
  request = built.request;
});

afterEach(async () => {
  await dispose?.();
  test.close();
});

describe("the file imports API", () => {
  it("requires a session", async () => {
    const response = await request("/api/imports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "spotify-extended" }),
    });

    expect(response.status).toBe(401);
  });

  it("hides the route when file imports are off", async () => {
    const disabled = await build(false);
    const response = await disabled.request(
      "/api/imports",
      signedIn({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "spotify-extended" }),
      }),
    );

    await disabled.dispose();

    expect(response.status).toBe(404);
  });

  it("creates an import job and starts its workflow", async () => {
    const response = await post("/api/imports", {
      kind: "spotify-extended",
      fileName: "history.json",
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      kind: "import",
      status: "queued",
      params: { kind: "spotify-extended", fileName: "history.json" },
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ kind: "import" });
  });

  it("creates a Last.fm backfill job for the account's connection", async () => {
    lastfmIdentity("identity-lastfm", "account-1");

    const response = await post("/api/imports/lastfm/backfill", {});
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      kind: "import",
      status: "queued",
      params: { kind: "lastfm-backfill", identityId: "identity-lastfm" },
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ kind: "import" });
  });

  it("hides the Last.fm backfill when the service is off", async () => {
    lastfmIdentity("identity-lastfm", "account-1");

    const disabled = await build(true, false);
    const response = await disabled.request(
      "/api/imports/lastfm/backfill",
      signedIn({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    await disabled.dispose();

    expect(response.status).toBe(404);
  });

  it("answers 404 when the account has no Last.fm connection", async () => {
    const response = await post("/api/imports/lastfm/backfill", {});

    expect(response.status).toBe(404);
  });

  it("answers another account's connection as 404", async () => {
    lastfmIdentity("identity-other", "account-2");

    const response = await post("/api/imports/lastfm/backfill", {
      identityId: "identity-other",
    });

    expect(response.status).toBe(404);
  });

  it("rejects a CSV without a column mapping", async () => {
    const response = await post("/api/imports", { kind: "csv" });

    expect(response.status).toBe(400);
  });

  it("stops a third active job with the declared 409", async () => {
    jobRow("active-1", "account-1");
    jobRow("active-2", "account-1");

    const response = await post("/api/imports", { kind: "spotify-extended" });

    expect(response.status).toBe(409);
  });

  it("writes a batch to the account's store with the file source", async () => {
    jobRow("job-batch", "account-1");

    const response = await post("/api/imports/job-batch/batches", {
      index: 0,
      bytesRead: 40,
      bytesTotal: 100,
      plays: [play],
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ index: 0, inserted: 1 });
    expect(ingestCalls).toHaveLength(1);
    expect(ingestCalls[0]).toMatchObject({
      source: "file:spotify-extended",
      plays: [play],
    });
    expect(events.at(-1)).toMatchObject({
      type: "progress",
      done: 40,
      total: 100,
    });
  });

  it("answers another account's job as 404", async () => {
    jobRow("job-other", "account-2");

    const response = await post("/api/imports/job-other/batches", {
      index: 0,
      bytesRead: 1,
      bytesTotal: 1,
      plays: [play],
    });

    expect(response.status).toBe(404);
  });

  it("refuses a batch once the job is terminal", async () => {
    jobRow("job-done", "account-1", "succeeded");

    const response = await post("/api/imports/job-done/batches", {
      index: 0,
      bytesRead: 1,
      bytesTotal: 1,
      plays: [play],
    });

    expect(response.status).toBe(409);
    expect(ingestCalls).toHaveLength(0);
  });

  it("rejects a batch over the 2,000-play cap", async () => {
    jobRow("job-big", "account-1");

    const response = await post("/api/imports/job-big/batches", {
      index: 0,
      bytesRead: 1,
      bytesTotal: 1,
      plays: Array.from({ length: 2_001 }, (_, index) => ({
        ...play,
        sourcePlayId: `play-${index}`,
      })),
    });

    expect(response.status).toBe(400);
  });

  it("completes a job with the import's totals", async () => {
    jobRow("job-complete", "account-1");

    const response = await post("/api/imports/job-complete/complete", {
      ok: true,
      batches: 3,
      inserted: 5_999,
      duplicates: 1,
      skipped: 7,
    });

    expect(response.status).toBe(200);
    expect(events.at(-1)).toMatchObject({
      type: "done",
      result: { batches: 3, inserted: 5_999, duplicates: 1, skipped: 7 },
    });
  });

  it("fails a job with the parser's message", async () => {
    jobRow("job-fail", "account-1");

    const response = await post("/api/imports/job-fail/complete", {
      ok: false,
      error: "The archive has no history section.",
    });

    expect(response.status).toBe(200);
    expect(events.at(-1)).toMatchObject({
      type: "failed",
      error: "The archive has no history section.",
    });
  });

  it("is idempotent when a success is completed twice", async () => {
    jobRow("job-twice", "account-1", "succeeded");

    const response = await post("/api/imports/job-twice/complete", {
      ok: true,
      batches: 1,
      inserted: 1,
      duplicates: 0,
      skipped: 0,
    });

    expect(response.status).toBe(200);
    expect(events).toHaveLength(0);
  });

  it("does not treat a transfer job as an import", async () => {
    jobRow("job-transfer", "account-1", "running", '{"source":"spotify"}', "transfer");

    const response = await post("/api/imports/job-transfer/batches", {
      index: 0,
      bytesRead: 1,
      bytesTotal: 1,
      plays: [play],
    });

    expect(response.status).toBe(404);
  });
});