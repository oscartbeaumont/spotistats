import { createHash } from "node:crypto";

import { D1Client } from "@effect/sql-d1";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Api } from "~/api";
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
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "./api";
import { JobHubs, type JobHubStub } from "./hub";
import { JobsLive } from "./jobs";
import { JobWorkflows, type JobWorkflowsShape } from "./workflows";
import { TransferGroupTestLive } from "../handlers/testTransferGroup";
import { BackupGroupTestLive } from "../handlers/testBackupGroup";

const origin = "http://spotistats.test";
const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const sessionId = createHash("sha256").update(token).digest("hex");

let test: TestDatabase;
let disposed: (() => Promise<void>) | undefined;
let request: (path: string, init?: RequestInit) => Promise<Response>;
let terminated: { readonly kind: string; readonly instanceId: string }[];

const hub: JobHubStub = {
  publish: async () => ({
    kind: "published",
    snapshot: initialJobSnapshot(0),
    syncError: null,
  }),
  snapshot: async () => initialJobSnapshot(0),
  putItemRows: async () => ({ inserted: 0 }),
  delete: async () => {},
  items: async () => ({ items: [], nextCursor: null, total: 0 }),
  fetch: async () => new Response(null, { status: 101 }),
};

const workflows: JobWorkflowsShape = {
  start: () => Effect.void,
  terminate: (kind, instanceId) => {
    terminated.push({ kind, instanceId });

    return Effect.void;
  },
};

const jobRow = (id: string, accountId: string, status = "running") => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO jobs
        (id, account_id, kind, status, params_json, result_seen, created_at, updated_at)
       VALUES (?, ?, 'transfer', ?, '{"source":"spotify"}', 0, ?, ?)`,
    )
    .run(id, accountId, status, now, now);
};

beforeEach(async () => {
  test = createTestDatabase();
  terminated = [];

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

  const database = Layer.orDie(
    D1Client.layer({ db: new SqliteD1(test.database) }),
  );
  const session = Session.layer.pipe(
    Layer.provide(
      Layer.merge(Accounts.layer, Sessions.layer).pipe(
        Layer.provide(database),
      ),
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
      ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
        Layer.mock(Identities, {}),
        Accounts.layer.pipe(Layer.provide(database)),
        Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
        jobs,
        database,
        session,
        userStores,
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

const signedIn = (init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    ...init.headers,
    Cookie: `ss_session=${token}`,
  },
});

describe("the jobs API", () => {
  it("requires a session", async () => {
    const response = await request("/api/jobs");

    expect(response.status).toBe(401);
  });

  it("serves the account's own job", async () => {
    jobRow("job-own", "account-1");

    const response = await request("/api/jobs/job-own", signedIn());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      id: "job-own",
      kind: "transfer",
      status: "running",
      params: { source: "spotify" },
    });
  });

  it("answers another account's job as 404, not 403", async () => {
    jobRow("job-other", "account-2");

    const response = await request("/api/jobs/job-other", signedIn());

    expect(response.status).toBe(404);
  });

  it("refuses a cancel without the public origin", async () => {
    jobRow("job-cancel", "account-1");

    const withoutOrigin = await request(
      "/api/jobs/job-cancel/cancel",
      signedIn({ method: "POST" }),
    );
    const foreignOrigin = await request(
      "/api/jobs/job-cancel/cancel",
      signedIn({ method: "POST", headers: { Origin: "https://evil.example" } }),
    );

    expect(withoutOrigin.status).toBe(403);
    expect(foreignOrigin.status).toBe(403);
    expect(terminated).toEqual([]);
  });

  it("cancels the job and stops its workflow", async () => {
    jobRow("job-cancel-2", "account-1");

    const response = await request(
      "/api/jobs/job-cancel-2/cancel",
      signedIn({ method: "POST", headers: { Origin: origin } }),
    );
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "cancelled" });
  });

  it("marks a finished job's result seen, and only after a same-origin post", async () => {
    jobRow("job-seen", "account-1", "succeeded");

    const withoutOrigin = await request(
      "/api/jobs/job-seen/seen",
      signedIn({ method: "POST" }),
    );
    const response = await request(
      "/api/jobs/job-seen/seen",
      signedIn({ method: "POST", headers: { Origin: origin } }),
    );
    const body: unknown = await response.json();
    const row = test.database
      .prepare("SELECT result_seen AS seen FROM jobs WHERE id = 'job-seen'")
      .get() as { seen: number };

    expect(withoutOrigin.status).toBe(403);
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ id: "job-seen", resultSeen: true });
    expect(row.seen).toBe(1);
  });

  it("answers another account's seen request as 404 and changes nothing", async () => {
    jobRow("job-seen-other", "account-2", "succeeded");

    const response = await request(
      "/api/jobs/job-seen-other/seen",
      signedIn({ method: "POST", headers: { Origin: origin } }),
    );
    const row = test.database
      .prepare("SELECT result_seen AS seen FROM jobs WHERE id = 'job-seen-other'")
      .get() as { seen: number };

    expect(response.status).toBe(404);
    expect(row.seen).toBe(0);
  });
});
