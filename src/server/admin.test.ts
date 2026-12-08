import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import type { Env } from "./env";
import {
  adminAuthorized,
  createAdminHandler,
  readAdminToken,
} from "./admin";
import { SqliteD1 } from "./sqliteD1";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();

  test.database
    .prepare(
      `INSERT INTO spotify_tracking_users
         (spotify_user_id, display_name, email, enabled, consented_at,
          disabled_at, created_at, updated_at, last_read_at)
       VALUES ('user-a', 'Ada', NULL, 1, 100, NULL, 1000, 1000, 1000)`,
    )
    .run();
});

afterEach(() => test.close());

const token = "test-admin-token";

interface StartOptions {
  readonly id?: string;
  readonly params?: unknown;
}

const setup = (options: { failStart?: string } = {}) => {
  const starts: StartOptions[] = [];
  const create = vi.fn(async (input: StartOptions) => {
    if (options.failStart !== undefined) throw new Error(options.failStart);

    starts.push(input);

    return {};
  });

  // SAFETY: the admin handler only calls `create`; the rest of the Workflow
  // binding is platform surface this test never exercises.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- Workflow bindings are platform classes
  const legacyMigration = { create } as unknown as Env["LEGACY_MIGRATION"];

  const handler = createAdminHandler({
    db: new SqliteD1(test.database),
    adminToken: token,
    legacyMigration,
    runId: () => "run-1",
    now: () => 5_000,
  });

  const call = (path: string, init: RequestInit = {}) =>
    handler(new Request(`https://spotistats.test${path}`, init));

  return { call, create, starts };
};

const authorized = (method = "POST") => ({
  method,
  headers: { authorization: `Bearer ${token}` },
});

const authRequest = (value?: string) =>
  new Request("https://x.test", {
    headers: value === undefined ? {} : { authorization: value },
  });

const runRow = (id = "run-1") =>
  test.database
    .prepare(
      `SELECT status, users_total AS usersTotal, users_done AS usersDone,
              users_failed AS usersFailed, error
       FROM legacy_migrations WHERE id = ?`,
    )
    .get(id) as
    | {
        status: string;
        usersTotal: number;
        usersDone: number;
        usersFailed: number;
        error: string | null;
      }
    | undefined;

describe("admin token", () => {
  it("reads only a bearer token", () => {
    const withBearer = new Request("https://x.test", {
      headers: { authorization: "Bearer abc" },
    });
    const basic = new Request("https://x.test", {
      headers: { authorization: "Basic abc" },
    });
    const empty = new Request("https://x.test");

    expect(readAdminToken(withBearer)).toBe("abc");
    expect(readAdminToken(basic)).toBeNull();
    expect(readAdminToken(empty)).toBeNull();
  });

  it("refuses a missing, empty or wrong secret", () => {
    expect(adminAuthorized(authRequest(), "secret")).toBe(false);
    expect(adminAuthorized(authRequest("Bearer "), "secret")).toBe(false);
    expect(adminAuthorized(authRequest("Bearer wrong"), "secret")).toBe(false);
    expect(adminAuthorized(authRequest("Bearer secret"), "secret")).toBe(true);
    // An unset ADMIN_TOKEN must never authorise everybody.
    expect(adminAuthorized(authRequest("Bearer "), "")).toBe(false);
    expect(adminAuthorized(authRequest("Bearer anything"), "  ")).toBe(false);
    // A secret binding that was never set arrives as undefined, not "".
    expect(adminAuthorized(authRequest("Bearer "), undefined)).toBe(false);
    expect(adminAuthorized(authRequest("Bearer anything"), undefined)).toBe(false);
  });
});

describe("POST /api/admin/migrations/legacy", () => {
  it("is 401 without the admin token", async () => {
    const { call, create } = setup();
    const response = await call("/api/admin/migrations/legacy", {
      method: "POST",
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a run and starts the coordinator", async () => {
    const { call, create } = setup();
    const response = await call(
      "/api/admin/migrations/legacy",
      authorized(),
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: "run-1" });
    expect(create).toHaveBeenCalledWith({
      id: "legacy-run-1",
      params: { runId: "run-1", only: null },
    });
    expect(runRow()).toMatchObject({
      status: "running",
      usersTotal: 0,
      usersDone: 0,
      usersFailed: 0,
    });
  });

  it("re-runs one user when ?user= names an existing legacy user", async () => {
    const { call, create } = setup();
    const response = await call(
      "/api/admin/migrations/legacy?user=user-a",
      authorized(),
    );

    expect(response.status).toBe(202);
    expect(create).toHaveBeenCalledWith({
      id: "legacy-run-1",
      params: { runId: "run-1", only: "user-a" },
    });
  });

  it("404s an unknown user without creating a run", async () => {
    const { call, create } = setup();
    const response = await call(
      "/api/admin/migrations/legacy?user=missing",
      authorized(),
    );

    expect(response.status).toBe(404);
    expect(create).not.toHaveBeenCalled();
    expect(runRow()).toBeUndefined();
  });

  it("marks the run failed when the coordinator cannot start", async () => {
    const { call } = setup({ failStart: "workflow binding unavailable" });
    const response = await call(
      "/api/admin/migrations/legacy",
      authorized(),
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: "workflow-start-failed",
    });
    expect(runRow()).toMatchObject({
      status: "failed",
      error: "Could not start the coordinator: workflow binding unavailable",
    });
  });

  it("rejects the wrong method", async () => {
    const { call } = setup();
    const response = await call(
      "/api/admin/migrations/legacy",
      authorized("GET"),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

describe("GET /api/admin/migrations/legacy/:id", () => {
  it("reports the run's progress and final report", async () => {
    test.database
      .prepare(
        `INSERT INTO legacy_migrations
           (id, status, users_total, users_done, users_failed, report_json,
            error, created_at, updated_at, finished_at)
         VALUES ('run-1', 'succeeded', 2, 2, 0, '{"users":[]}', NULL, 100, 200, 300)`,
      )
      .run();

    const { call } = setup();
    const response = await call(
      "/api/admin/migrations/legacy/run-1",
      authorized("GET"),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "run-1",
      status: "succeeded",
      usersTotal: 2,
      usersDone: 2,
      usersFailed: 0,
      startedAt: 100,
      updatedAt: 200,
      finishedAt: 300,
      error: null,
      report: { users: [] },
    });
  });

  it("404s an unknown run and a malformed id", async () => {
    const { call } = setup();

    expect(
      (await call("/api/admin/migrations/legacy/nope", authorized("GET")))
        .status,
    ).toBe(404);
    expect(
      (
        await call(
          "/api/admin/migrations/legacy/a/b",
          authorized("GET"),
        )
      ).status,
    ).toBe(404);
  });

  it("rejects the wrong method", async () => {
    const { call } = setup();
    const response = await call(
      "/api/admin/migrations/legacy/run-1",
      authorized(),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});
