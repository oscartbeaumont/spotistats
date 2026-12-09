import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { randomToken, sha256Hex } from "./crypto";
import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import type { Env } from "./env";
import {
  createPlaybackTokenHandler,
  hasPlaybackScopes,
  playbackTokenPath,
} from "./playbackToken";
import { ServiceUnauthorized } from "./services/errors";
import type { IdentityTokensService } from "./services/tokens";
import { SqliteD1 } from "./sqliteD1";

/**
 * `GET /api/spotify/playback-token` (T35).
 *
 * The token store is injected, so these tests pin the route's own decisions:
 * who may ask, which method, and the difference between "no connection",
 * "reconnect", and a usable token. No encryption key or provider is involved.
 */

let test: TestDatabase;
let cookie: string;

const accountId = "account-1";
const now = 1_800_000_000_000;

const tokens: IdentityTokensService = {
  get: () => Effect.succeed({ accessToken: "playback-token", expiresAtMs: now + 3_600_000 }),
};

// Only the database is read on the injected path; the rest of the binding set
// is irrelevant here, so a partial Worker env is enough.
const makeEnv = (): Env =>
  // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial binding set is enough for this route
  ({ DB: new SqliteD1(test.database), FLAGS_OVERRIDE: "{}" }) as unknown as Env;

const addIdentity = (
  service: string,
  scopes: string,
  status: "active" | "reauth_required" | "revoked" = "active",
): void => {
  test.database
    .prepare(
      `INSERT INTO identities
        (id, account_id, service, external_user_id, scopes, status, history_sync,
         next_sync_after, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'off', 0, ?, ?)`,
    )
    .run(
      `${service}-identity`,
      accountId,
      service,
      `external-${service}`,
      scopes,
      status,
      now,
      now,
    );
};

const request = (options: { readonly cookie?: string; readonly method?: string } = {}) =>
  new Request(`http://localhost${playbackTokenPath}`, {
    method: options.method ?? "GET",
    headers: options.cookie === undefined ? {} : { cookie: options.cookie },
  });

const handlerFor = (tok: IdentityTokensService = tokens) =>
  createPlaybackTokenHandler(makeEnv(), { tokens: tok, now: () => now });

beforeEach(async () => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, 'Dana', 'UTC', ?, ?, ?)",
    )
    .run(accountId, now, now, now);

  const token = randomToken();
  const hash = await Effect.runPromise(sha256Hex(token));
  cookie = `ss_session=${token}`;
  test.database
    .prepare(
      "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, NULL)",
    )
    .run(hash, accountId, now, now + 30 * 86_400_000, now);
});

afterEach(() => {
  vi.restoreAllMocks();
  test.close();
});

describe("hasPlaybackScopes", () => {
  it("requires both streaming and playback control", () => {
    expect(
      hasPlaybackScopes({
        scopes: "streaming user-modify-playback-state user-read-email",
      }),
    ).toBe(true);
    expect(hasPlaybackScopes({ scopes: "streaming" })).toBe(false);
    expect(hasPlaybackScopes({ scopes: "" })).toBe(false);
  });
});

describe("GET /api/spotify/playback-token", () => {
  it("answers 401 without a session cookie", async () => {
    const response = await handlerFor()(request());

    expect(response?.status).toBe(401);
    expect(await response?.json()).toMatchObject({ error: "unauthorized" });
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a method other than GET", async () => {
    const response = await handlerFor()(request({ cookie, method: "POST" }));

    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("GET");
  });

  it("answers 404 when the account has no Spotify connection", async () => {
    addIdentity("lastfm", "read");

    const response = await handlerFor()(request({ cookie }));

    expect(response?.status).toBe(404);
    expect(await response?.json()).toMatchObject({ error: "no-connection" });
  });

  it("answers 409 when the connection lacks the playback scopes", async () => {
    addIdentity("spotify", "user-read-email user-top-read");

    const response = await handlerFor()(request({ cookie }));

    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({ error: "missing-scopes" });
  });

  it("answers 409 when Spotify needs reconnecting", async () => {
    addIdentity(
      "spotify",
      "streaming user-modify-playback-state",
      "reauth_required",
    );

    const response = await handlerFor()(request({ cookie }));

    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({ error: "reauth-required" });
  });

  it("turns a rejected token into a reconnect answer, not an outage", async () => {
    addIdentity("spotify", "streaming user-modify-playback-state");

    const response = await handlerFor({
      get: () =>
        Effect.fail(
          new ServiceUnauthorized({
            service: "spotify",
            message: "The refresh token was revoked.",
          }),
        ),
    })(request({ cookie }));

    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({ error: "reauth-required" });
  });

  it("returns the token and its expiry for a usable connection", async () => {
    addIdentity("spotify", "streaming user-modify-playback-state");

    const response = await handlerFor()(request({ cookie }));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(await response?.json()).toEqual({
      accessToken: "playback-token",
      expiresAtMs: now + 3_600_000,
    });
  });
});
