import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FlagsSource } from "../flags";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import type { AppleBindings } from "../services/apple";
import {
  generateAppleKeyPair,
  limiterNamespace,
  limiterStub,
} from "../services/apple/testSupport";
import { SqliteD1 } from "../sqliteD1";
import {
  appleDeveloperTokenPath,
  appleMusicTokenPath,
  createAppleHandler,
} from "./apple";

/** 32 bytes of base64, so T04's crypto accepts the key. */
const tokenKey = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

const at = 1_800_000_000_000;

const key = await generateAppleKeyPair();

const bindings: AppleBindings = {
  UPSTREAM_LIMITER: limiterNamespace(limiterStub()),
  APPLE_TEAM_ID: "TEAM123456",
  APPLE_KEY_ID: "KEY7890123",
  APPLE_PRIVATE_KEY: key.privateKeyPem,
  APPLE_CLIENT_ID: "com.spotistats.web",
  APPLE_CLIENT_SECRET: "client-secret.jwt",
};

// 32 random bytes in unpadded base64url, the shape the session cookie holds.
const sessionToken = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

const sessionId = createHash("sha256").update(sessionToken).digest("hex");

const flags = (enabled: boolean): FlagsSource => ({
  FLAGS_OVERRIDE: JSON.stringify({ "service-apple-music": enabled }),
});

let test: TestDatabase;
let handler: (request: Request) => Promise<Response>;

const insertSession = (accountId = "account-1") => {
  test.database.exec(
    `INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at)
     VALUES ('${sessionId}', '${accountId}', 1, 9999999999999, 1)`,
  );
};

const insertAppleIdentity = (externalUserId = "apple-user-1") => {
  test.database.exec(
    `INSERT INTO identities
       (id, account_id, service, external_user_id, scopes, status, history_sync,
        next_sync_after, created_at, updated_at)
     VALUES
       ('identity-1', 'account-1', 'apple-music', '${externalUserId}', 'name email',
        'active', 'off', 0, 1, 1)`,
  );
};

const makeHandler = (options: {
  enabled?: boolean;
  withSession?: boolean;
  withAppleIdentity?: boolean;
}) => {
  test = createTestDatabase();
  test.database.exec(
    `INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at)
     VALUES ('account-1', 'Ada', 'UTC', 1, 1, 1)`,
  );

  if (options.withSession !== false) insertSession();
  if (options.withAppleIdentity !== false) insertAppleIdentity();

  handler = createAppleHandler({
    db: new SqliteD1(test.database),
    flags: flags(options.enabled ?? true),
    tokenKey,
    bindings,
    now: () => at,
  });
};

const request = (
  path: string,
  init: RequestInit = {},
  cookie = `ss_session=${sessionToken}`,
): Promise<Response> => {
  const headers = new Headers(init.headers);

  if (cookie !== "") headers.set("cookie", cookie);

  return handler(
    new Request(`https://spotistats.test${path}`, { ...init, headers }),
  );
};

const jsonRequest = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const storefrontResponse = (storefront = "us"): Response =>
  Response.json({ data: [{ id: storefront, type: "storefronts" }] });

afterEach(() => {
  vi.unstubAllGlobals();
  test?.close();
});

describe("GET /api/apple/developer-token", () => {
  beforeEach(() => makeHandler({}));

  it("returns a signed developer token", async () => {
    const response = await request(appleDeveloperTokenPath);
    const body = await response.json<{
      token: string;
      expiresAt: number;
    }>();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(body.expiresAt).toBeGreaterThan(at);

    const [encodedHeader = ""] = body.token.split(".");
    const header = JSON.parse(atob(encodedHeader)) as {
      readonly alg: string;
      readonly kid: string;
    };

    expect(header).toMatchObject({ alg: "ES256", kid: "KEY7890123" });
  });

  it("is a 401 without a session", async () => {
    expect((await request(appleDeveloperTokenPath, {}, "")).status).toBe(401);
  });

  it("is a 404 while the Apple flag is off", async () => {
    makeHandler({ enabled: false });

    expect((await request(appleDeveloperTokenPath)).status).toBe(404);
  });

  it("is a 404 while the flag is off even without a session", async () => {
    // The flag wins over authentication, so a disabled service never answers
    // 401 and reveals that the route exists.
    makeHandler({ enabled: false, withSession: false });

    expect((await request(appleDeveloperTokenPath, {}, "")).status).toBe(404);
  });

  it("is a 405 for a non-GET method", async () => {
    const response = await request(appleDeveloperTokenPath, { method: "POST" });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});

describe("POST /api/connections/apple-music/music-token", () => {
  it("verifies and stores the Music User Token", async () => {
    makeHandler({});
    const fetchMock = vi.fn(async () => storefrontResponse("gb"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await request(
      appleMusicTokenPath,
      jsonRequest({ musicUserToken: "music-user-token" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      connected: true,
      storefront: "gb",
    });

    const row = test.database
      .prepare(
        `SELECT access_token_enc AS access, refresh_token_enc AS refresh,
                access_expires_at AS expires
         FROM identities WHERE id = 'identity-1'`,
      )
      .get() as { access: string | null; refresh: string | null; expires: number | null };

    expect(row.access).toMatch(/^v1\./);
    expect(row.refresh).toBe(row.access);
    expect(row.expires).toBeNull();
  });

  it("rejects a token Apple refuses and stores nothing", async () => {
    makeHandler({});
    vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid", { status: 401 })));

    const response = await request(
      appleMusicTokenPath,
      jsonRequest({ musicUserToken: "bad-token" }),
    );

    expect(response.status).toBe(400);

    const row = test.database
      .prepare(
        `SELECT access_token_enc AS access, refresh_token_enc AS refresh
         FROM identities WHERE id = 'identity-1'`,
      )
      .get() as { access: string | null; refresh: string | null };

    expect(row.access).toBeNull();
    expect(row.refresh).toBeNull();
  });

  it("is a 400 for a body that is not a Music User Token", async () => {
    makeHandler({});

    expect(
      (
        await request(
          appleMusicTokenPath,
          jsonRequest({ musicUserToken: "" }),
        )
      ).status,
    ).toBe(400);
  });

  it("is a 404 when the account has no Apple identity", async () => {
    makeHandler({ withAppleIdentity: false });

    expect(
      (
        await request(
          appleMusicTokenPath,
          jsonRequest({ musicUserToken: "music-user-token" }),
        )
      ).status,
    ).toBe(404);
  });

  it("is a 404 while the Apple flag is off", async () => {
    makeHandler({ enabled: false });

    expect(
      (
        await request(
          appleMusicTokenPath,
          jsonRequest({ musicUserToken: "music-user-token" }),
        )
      ).status,
    ).toBe(404);
  });

  it("is a 404 while the flag is off even without a session", async () => {
    makeHandler({ enabled: false, withSession: false });

    expect(
      (
        await request(
          appleMusicTokenPath,
          jsonRequest({ musicUserToken: "music-user-token" }),
          "",
        )
      ).status,
    ).toBe(404);
  });

  it("is a 401 without a session", async () => {
    makeHandler({});

    expect(
      (
        await request(
          appleMusicTokenPath,
          jsonRequest({ musicUserToken: "music-user-token" }),
          "",
        )
      ).status,
    ).toBe(401);
  });

  it("is a 405 for a GET", async () => {
    makeHandler({});

    const response = await request(appleMusicTokenPath);

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

describe("unknown Apple paths", () => {
  it("answers 404", async () => {
    makeHandler({});

    expect((await request("/api/apple/something")).status).toBe(404);
  });
});
