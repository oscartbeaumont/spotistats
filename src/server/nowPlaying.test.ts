import { Effect, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { randomToken, sha256Hex } from "./crypto";
import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import type { Env } from "./env";
import { createNowPlayingHandler, nowPlayingPath } from "./nowPlaying";
import {
  capabilitiesOf,
  defineMusicService,
} from "./services/capabilities";
import {
  ServiceDisabled,
  ServiceUnauthorized,
  ServiceUpstreamError,
} from "./services/errors";
import type { MusicService } from "./services/MusicService";
import type { NowPlaying } from "./services/model";
import type { MusicServicesService } from "./services/registry";
import type { IdentityTokensService } from "./services/tokens";
import { SqliteD1 } from "./sqliteD1";

/**
 * The now-playing route (T29).
 *
 * The route's own decisions are what these tests pin: who may ask, which
 * method, which connected service answers, what happens when one connection
 * fails, and that a rejected token is marked for re-authorisation instead of
 * being swallowed. The service registry and token store are injected, so no
 * provider or encryption key is involved.
 */

let test: TestDatabase;
let cookie: string;

const accountId = "account-1";
const now = 1_800_000_000_000;

const auth: MusicService["auth"] = {
  supportsPkce: true,
  scopes: { read: [], write: [] },
  authorizeUrl: () => "https://example.test/authorize",
  exchangeCode: () => Effect.die("not used"),
  refresh: () => Effect.die("not used"),
  identity: () => Effect.die("not used"),
};

const track = (service: "spotify" | "lastfm", title: string): NowPlaying => ({
  track: {
    service,
    id: `${service}-${title}`,
    title,
    artists: [`${title} Artist`],
    album: null,
    durationMs: 200_000,
    isrc: null,
    imageUrl: null,
    url: null,
  },
  progressMs: 1_000,
  isPlaying: true,
});

const service = (
  id: "spotify" | "lastfm",
  nowPlaying: MusicService["nowPlaying"],
): MusicService =>
  defineMusicService({
    id,
    auth,
    history: Option.none(),
    backfill: Option.none(),
    nowPlaying,
    top: Option.none(),
    libraryRead: Option.none(),
    libraryWrite: Option.none(),
    catalog: Option.none(),
  });

const playing = (value: NowPlaying): MusicService["nowPlaying"] =>
  Option.some({
    nowPlaying: () => Effect.succeedSome(value),
  });

const registry = (services: readonly MusicService[]): MusicServicesService => {
  const byId = new Map(services.map((entry) => [entry.id, entry]));

  return {
    get: (id) => {
      const found = byId.get(id);

      return found
        ? Effect.succeed(found)
        : Effect.fail(new ServiceDisabled({ service: id }));
    },
    enabled: () => Effect.succeed(services.map((entry) => entry.id)),
    capabilities: (id) => byId.get(id)?.capabilities ?? capabilitiesOf(id),
  };
};

const tokens: IdentityTokensService = {
  get: () => Effect.succeed({ accessToken: "test-token", expiresAtMs: null }),
};

// The route only reads DB on the injected path; the rest of the binding set is
// irrelevant here, so a partial Worker env is enough.
const makeEnv = (): Env =>
  // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial binding set is enough for this route
  ({ DB: new SqliteD1(test.database), FLAGS_OVERRIDE: "{}" }) as unknown as Env;

const addIdentity = (
  id: string,
  service: string,
  status: "active" | "reauth_required" | "revoked" = "active",
): void => {
  test.database
    .prepare(
      `INSERT INTO identities
        (id, account_id, service, external_user_id, scopes, status, history_sync,
         next_sync_after, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', ?, 'on', 0, ?, ?)`,
    )
    .run(id, accountId, service, `external-${id}`, status, now, now);
};

const identityRow = (id: string) =>
  test.database
    .prepare(
      "SELECT status, last_error AS lastError FROM identities WHERE id = ?",
    )
    .get(id) as { status: string; lastError: string | null } | undefined;

const request = (options: {
  readonly cookie?: string;
  readonly method?: string;
} = {}) =>
  new Request(`http://localhost${nowPlayingPath}`, {
    method: options.method ?? "GET",
    headers: options.cookie === undefined ? {} : { cookie: options.cookie },
  });

const handlerFor = (services: readonly MusicService[]) =>
  createNowPlayingHandler(makeEnv(), {
    music: registry(services),
    tokens,
    now: () => now,
  });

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

describe("GET /api/now-playing", () => {
  it("answers 401 without a session cookie", async () => {
    const response = await handlerFor([
      service("spotify", playing(track("spotify", "Neon Hours"))),
    ])(request());

    expect(response?.status).toBe(401);
    expect(await response?.json()).toEqual({ error: "Unauthorized" });
  });

  it("refuses a method other than GET", async () => {
    const response = await handlerFor([])(
      request({ cookie, method: "POST" }),
    );

    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("GET");
  });

  it("answers JSON null when no connection reports a track", async () => {
    addIdentity("identity-1", "spotify");

    const response = await handlerFor([
      service("spotify", Option.none()),
    ])(request({ cookie }));

    expect(response?.status).toBe(200);
    expect(await response?.json()).toBeNull();
  });

  it("prefers Spotify over Last.fm when both report a track", async () => {
    addIdentity("identity-lastfm", "lastfm");
    addIdentity("identity-spotify", "spotify");
    const lastfm = vi.fn(() => Effect.succeedSome(track("lastfm", "Elsewhere")));

    const response = await handlerFor([
      service("lastfm", Option.some({ nowPlaying: lastfm })),
      service("spotify", playing(track("spotify", "Neon Hours"))),
    ])(request({ cookie }));

    expect(await response?.json()).toMatchObject({
      service: "spotify",
      title: "Neon Hours",
    });
    expect(lastfm).not.toHaveBeenCalled();
  });

  it("falls through to Last.fm when Spotify fails, and logs the skip", async () => {
    addIdentity("identity-spotify", "spotify");
    addIdentity("identity-lastfm", "lastfm");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await handlerFor([
      service(
        "spotify",
        Option.some({
          nowPlaying: () =>
            Effect.fail(
              new ServiceUpstreamError({
                service: "spotify",
                status: 503,
                message: "temporarily unavailable",
              }),
            ),
        }),
      ),
      service("lastfm", playing(track("lastfm", "Elsewhere"))),
    ])(request({ cookie }));

    expect(await response?.json()).toMatchObject({
      service: "lastfm",
      title: "Elsewhere",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("ServiceUpstreamError"),
    );
    expect(warn.mock.calls[0]?.[0]).toContain("identity-spotify");
  });

  it("skips a connection that is not active", async () => {
    addIdentity("identity-spotify", "spotify", "reauth_required");
    addIdentity("identity-lastfm", "lastfm");
    const spotify = vi.fn(() =>
      Effect.succeedSome(track("spotify", "Neon Hours")),
    );

    const response = await handlerFor([
      service("spotify", Option.some({ nowPlaying: spotify })),
      service("lastfm", playing(track("lastfm", "Elsewhere"))),
    ])(request({ cookie }));

    expect(await response?.json()).toMatchObject({ service: "lastfm" });
    expect(spotify).not.toHaveBeenCalled();
  });

  it("marks a rejected token for re-authorisation and still answers", async () => {
    addIdentity("identity-spotify", "spotify");

    const response = await handlerFor([
      service(
        "spotify",
        Option.some({
          nowPlaying: () =>
            Effect.fail(
              new ServiceUnauthorized({
                service: "spotify",
                message: "The access token was rejected.",
              }),
            ),
        }),
      ),
    ])(request({ cookie }));

    expect(response?.status).toBe(200);
    expect(await response?.json()).toBeNull();
    expect(identityRow("identity-spotify")).toEqual({
      status: "reauth_required",
      lastError: "The access token was rejected.",
    });
  });

  it("turns a database failure into a 502 rather than an empty answer", async () => {
    // The session still resolves from accounts/sessions; listing identities
    // then fails with the repository's typed UpstreamError.
    test.database.exec("DROP TABLE identities");

    const response = await handlerFor([
      service("spotify", playing(track("spotify", "Neon Hours"))),
    ])(request({ cookie }));

    expect(response?.status).toBe(502);
    expect(await response?.json()).toEqual({ error: "Unavailable" });
  });

  it("turns an unexpected defect into a 502 rather than an empty answer", async () => {
    addIdentity("identity-spotify", "spotify");

    const response = await handlerFor([
      service(
        "spotify",
        Option.some({
          nowPlaying: () => Effect.die(new Error("wiring bug")),
        }),
      ),
    ])(request({ cookie }));

    expect(response?.status).toBe(502);
  });
});
