import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { randomToken, sha256Base64Url, sha256Hex } from "../crypto";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import type {
  AuthorizeRequest,
  ExchangeCodeRequest,
  MusicService,
  OAuthProvider,
} from "../services/MusicService";
import { ServiceUnauthorized } from "../services/errors";
import { fakeService } from "../services/testDoubles";
import { SqliteD1 } from "../sqliteD1";
import type { FlagsSource } from "../flags";
import { createRateLimiter } from "../rateLimit";
import { verifyMergeOffer } from "./mergeOffer";
import {
  callbackPath,
  clearOAuthCookie,
  createAuthHandler,
  oauthCookie,
  oauthCookieName,
  oauthCookieNameFor,
  parseAuthPath,
} from "./routes";

/** 32 bytes of base64, so TOKEN_ENCRYPTION_KEY is accepted by T04's crypto. */
const tokenKey = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

const origin = "https://spotistats.test";
const providerOrigin = "https://provider.test";

const enabled = (service = "spotify"): FlagsSource => ({
  FLAGS_OVERRIDE: JSON.stringify({ [`service-${service}`]: true }),
});

const disabled = (service = "spotify"): FlagsSource => ({
  FLAGS_OVERRIDE: JSON.stringify({ [`service-${service}`]: false }),
});

interface Recorded {
  authorize?: AuthorizeRequest;
  exchange?: ExchangeCodeRequest;
}

const makeProvider = (
  recorded: Recorded,
  overrides: Partial<OAuthProvider> = {},
): OAuthProvider => ({
  supportsPkce: true,
  scopes: { read: ["read", "email"], write: ["write"] },
  authorizeUrl: (request) => {
    recorded.authorize = request;
    const params = new URLSearchParams({
      state: request.state,
      redirect_uri: request.redirectUri,
      scope: request.scopes.join(" "),
    });

    if (request.codeChallenge) {
      params.set("code_challenge", request.codeChallenge);
      params.set("code_challenge_method", "S256");
    }

    return `${providerOrigin}/authorize?${params.toString()}`;
  },
  exchangeCode: (request) => {
    recorded.exchange = request;

    return Effect.succeed({
      accessToken: `access-${request.code}`,
      refreshToken: "refresh-token",
      expiresInMs: 3_600_000,
      scopes: ["read", "email"],
    });
  },
  refresh: () =>
    Effect.succeed({
      accessToken: "refreshed",
      refreshToken: null,
      expiresInMs: 3_600_000,
      scopes: [],
    }),
  identity: () =>
    Effect.succeed({
      externalUserId: "provider-user",
      displayName: "Ada Lovelace",
      email: "ada@example.test",
      avatarUrl: "https://example.test/ada.png",
    }),
  ...overrides,
});

/** A movable clock, so a state's ten-minute window needs no waiting. */
interface Clock {
  now: number;
}

let test: TestDatabase;
let recorded: Recorded;
let clock: Clock;

const makeHandler = (
  options: {
    services?: readonly MusicService[];
    flags?: FlagsSource;
    now?: () => number;
  } = {},
) =>
  createAuthHandler({
    db: new SqliteD1(test.database),
    services: options.services ?? [
      fakeService("spotify", { auth: makeProvider(recorded) }),
    ],
    flags: options.flags ?? enabled(),
    tokenKey,
    publicOrigin: origin,
    now: options.now ?? (() => clock.now),
    // A window per test: the limits share one clock and never leak counts.
    rateLimit: createRateLimiter({
      limit: 20,
      windowMs: 60_000,
      now: () => clock.now,
    }),
  });

/** A handler on a worktree's local dev origin, which runs over plain http. */
const localOrigin = "http://localhost:5312";

const makeLocalHandler = () =>
  createAuthHandler({
    db: new SqliteD1(test.database),
    services: [fakeService("spotify", { auth: makeProvider(recorded) })],
    flags: enabled(),
    tokenKey,
    publicOrigin: origin,
    now: () => clock.now,
    rateLimit: createRateLimiter({
      limit: 20,
      windowMs: 60_000,
      now: () => clock.now,
    }),
  });

let handler: (request: Request) => Promise<Response>;

/** The nonce cookie the current flow's browser holds; `begin` refreshes it. */
let oauthNonce = "";

beforeEach(() => {
  test = createTestDatabase();
  recorded = {};
  clock = { now: 1_000_000 };
  oauthNonce = "";
  handler = makeHandler();
});

afterEach(() => test.close());

const location = (response: Response) => response.headers.get("location") ?? "";

const stateOf = (response: Response) =>
  new URL(location(response)).searchParams.get("state") ?? "";

const start = (query = "", cookie?: string) =>
  handler(
    new Request(`${origin}/api/auth/spotify/start${query}`, {
      headers: cookie ? { cookie } : {},
    }),
  );

const oauthCookieOf = (response: Response) =>
  new RegExp(`${oauthCookieName}_[A-Za-z0-9_-]{43}=([^;,\\s]+)`).exec(
    response.headers.get("set-cookie") ?? "",
  )?.[1] ?? "";

/**
 * Calls the callback as the browser that started the flow: the nonce cookie
 * is merged with any cookie the test passes. Pass `null` to simulate a
 * browser that never started this flow.
 */
const callback = (
  query: string,
  init: RequestInit = {},
  nonce: string | null = oauthNonce,
) => {
  const headers = new Headers(init.headers);

  if (nonce !== null) {
    const state = new URLSearchParams(query).get("state");
    const name = oauthCookieNameFor(state) ?? oauthCookieName;
    const cookie = headers.get("cookie");

    headers.set(
      "cookie",
      cookie === null ? `${name}=${nonce}` : `${cookie}; ${name}=${nonce}`,
    );
  }

  return handler(
    new Request(`${origin}/api/auth/spotify/callback${query}`, {
      ...init,
      headers,
    }),
  );
};

/** Follows a same-origin location as the flow's browser would. */
const follow = (path: string, nonce: string | null = oauthNonce) => {
  const state = new URL(path, origin).searchParams.get("state");
  const name = oauthCookieNameFor(state) ?? oauthCookieName;

  return handler(
    new Request(`${origin}${path}`, {
      headers: nonce === null ? {} : { cookie: `${name}=${nonce}` },
    }),
  );
};

const begin = async (query = "", cookie?: string) => {
  const response = await start(query, cookie);
  const state = stateOf(response);

  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

  oauthNonce = oauthCookieOf(response);

  expect(oauthNonce).toMatch(/^[A-Za-z0-9_-]{43}$/);

  return state;
};

const signIn = async (query = "") => {
  const state = await begin(query);

  return callback(`?code=code-1&state=${state}`);
};

interface AccountRow {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  timezone: string;
}

/** Rows as `node:sqlite` returns them; each reader asserts its own shape. */
const rowsOf = (query: string): unknown[] => test.database.prepare(query).all();

const accounts = () =>
  rowsOf(
    "SELECT id, display_name AS displayName, avatar_url AS avatarUrl, timezone FROM accounts ORDER BY id",
  ) as AccountRow[];

interface IdentityRow {
  id: string;
  accountId: string;
  service: string;
  externalUserId: string;
  scopes: string;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
}

const identities = () =>
  rowsOf(
    "SELECT id, account_id AS accountId, service, external_user_id AS externalUserId, scopes, access_token_enc AS accessTokenEnc, refresh_token_enc AS refreshTokenEnc FROM identities ORDER BY id",
  ) as IdentityRow[];

interface SessionListRow {
  id: string;
  accountId: string;
}

const sessions = () =>
  rowsOf(
    "SELECT id, account_id AS accountId FROM sessions ORDER BY id",
  ) as SessionListRow[];

const stateRow = (id: string) =>
  test.database
    .prepare(
      "SELECT service, intent, account_id AS accountId, code_verifier AS codeVerifier, nonce_hash AS nonceHash, tz, requested_scopes AS requestedScopes, return_to AS returnTo, expires_at AS expiresAt FROM oauth_states WHERE id = ?",
    )
    .get(id) as
    | {
        service: string;
        intent: string;
        accountId: string | null;
        codeVerifier: string | null;
        nonceHash: string | null;
        tz: string | null;
        requestedScopes: string;
        returnTo: string;
        expiresAt: number;
      }
    | undefined;

const insertAccount = (id: string, displayName = "Existing") => {
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, avatar_url, timezone, created_at, updated_at, last_seen_at) VALUES (?, ?, NULL, 'UTC', ?, ?, ?)",
    )
    .run(id, displayName, clock.now, clock.now, clock.now);
};

const insertIdentity = (
  id: string,
  accountId: string,
  options: {
    externalUserId?: string;
    scopes?: string;
    status?: string;
    lastError?: string | null;
  } = {},
) => {
  test.database
    .prepare(
      "INSERT INTO identities (id, account_id, service, external_user_id, display_name, scopes, status, last_error, history_sync, next_sync_after, created_at, updated_at) VALUES (?, ?, 'spotify', ?, 'Ada', ?, ?, ?, 'off', 0, ?, ?)",
    )
    .run(
      id,
      accountId,
      options.externalUserId ?? "provider-user",
      options.scopes ?? "read",
      options.status ?? "active",
      options.lastError ?? null,
      clock.now,
      clock.now,
    );
};

/** The profile row a sign-in or link may fill, created ahead of the flow. */
const insertProfile = (accountId: string, contactEmail: string | null = null) => {
  test.database
    .prepare(
      "INSERT INTO profiles (account_id, contact_email, updated_at) VALUES (?, ?, ?)",
    )
    .run(accountId, contactEmail, clock.now);
};

const profileAvatar = (accountId: string) =>
  test.database
    .prepare(
      "SELECT avatar_service AS avatarService FROM profiles WHERE account_id = ?",
    )
    .get(accountId) as { avatarService: string | null } | undefined;

const contactEmail = (accountId: string) =>
  test.database
    .prepare(
      "SELECT contact_email AS contactEmail, contact_email_verified AS contactEmailVerified FROM profiles WHERE account_id = ?",
    )
    .get(accountId) as
    | { contactEmail: string | null; contactEmailVerified: number }
    | undefined;

/** A live cookie for `accountId`; returns the raw token the browser holds. */
const signInAs = async (accountId: string) => {
  const token = randomToken();
  const hash = await Effect.runPromise(sha256Hex(token));

  test.database
    .prepare(
      "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, NULL)",
    )
    .run(hash, accountId, clock.now, clock.now + 30 * 24 * 3_600_000, clock.now);

  return token;
};

const cookieOf = (response: Response) =>
  /ss_session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1] ??
  "";

/** A start as one client address, so the per-address window is testable. */
const startFrom = (ip: string) =>
  handler(
    new Request(`${origin}/api/auth/spotify/start`, {
      headers: { "CF-Connecting-IP": ip },
    }),
  );

const startStateCount = () =>
  test.database.prepare("SELECT COUNT(*) AS count FROM oauth_states").get();

describe("auth paths", () => {
  it("keeps Spotify on the pre-rebuild redirect URI", () => {
    // Spotify's dashboard is registered against this path, so cutover day must
    // not need an edit there. Every other provider uses the generic path.
    expect(callbackPath("spotify")).toBe("/account/stats/callback");
    expect(callbackPath("lastfm")).toBe("/api/auth/lastfm/callback");
    expect(callbackPath("apple-music")).toBe("/api/auth/apple-music/callback");
  });

  it("dispatches Spotify's legacy callback path to the callback", () => {
    expect(parseAuthPath("/account/stats/callback")).toEqual({
      service: "spotify",
      action: "callback",
    });
    // The dashboard registers no trailing slash, but a copied URL can carry
    // one and the generic path already tolerates it.
    expect(parseAuthPath("/account/stats/callback/")).toEqual({
      service: "spotify",
      action: "callback",
    });
  });

  it("leaves the retired login path and unknown paths unclaimed", () => {
    expect(parseAuthPath("/account/stats/login")).toBeNull();
    expect(parseAuthPath("/api/auth/tidal/callback")).toBeNull();
    expect(parseAuthPath("/api/auth/spotify")).toBeNull();
  });
});

describe("start", () => {
  it("redirects to the provider with a single-use state and a PKCE challenge", async () => {
    const response = await start("?return=/overview&tz=Europe/London");

    expect(response.status).toBe(302);
    expect(location(response).startsWith(`${providerOrigin}/authorize?`)).toBe(
      true,
    );

    const authorize = recorded.authorize;

    expect(authorize).toBeDefined();

    const row = stateRow(authorize?.state ?? "");

    expect(row).toBeDefined();
    expect(row?.service).toBe("spotify");
    expect(row?.intent).toBe("signin");
    expect(row?.accountId).toBeNull();
    expect(row?.requestedScopes).toBe("read email");
    expect(row?.returnTo).toBe("/overview");
    expect(row?.tz).toBe("Europe/London");
    expect(row?.expiresAt).toBe(clock.now + 600_000);
    expect(row?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row?.nonceHash).toMatch(/^[a-f0-9]{64}$/);

    // The challenge is S256 of the stored verifier; the verifier itself never
    // reaches the provider.
    const expected = await Effect.runPromise(
      sha256Base64Url(row?.codeVerifier ?? ""),
    );
    const query = new URL(location(response)).searchParams;

    expect(query.get("code_challenge")).toBe(expected);
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("redirect_uri")).toBe(
      `${origin}/account/stats/callback`,
    );
  });

  it("issues a browser-bound nonce cookie for the auth routes", async () => {
    const response = await start();
    const cookie = response.headers.get("set-cookie") ?? "";

    expect(cookie).toMatch(
      new RegExp(`^${oauthCookieName}_[A-Za-z0-9_-]{43}=[A-Za-z0-9_-]{43}`),
    );
    // Scoped to Spotify's callback path, the only request that reads it.
    expect(cookie).toMatch(/Path=\/account\/stats\/callback/);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Secure/);
  });

  it("uses no PKCE challenge when the provider does not support it", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, { supportsPkce: false }),
        }),
      ],
    });

    const response = await start();
    const authorize = recorded.authorize;

    oauthNonce = oauthCookieOf(response);

    expect(authorize?.codeChallenge).toBeUndefined();
    expect(new URL(location(response)).searchParams.has("code_challenge")).toBe(
      false,
    );
    expect(stateRow(authorize?.state ?? "")?.codeVerifier).toBeNull();

    const state = stateOf(response);

    await callback(`?code=code-1&state=${state}`);

    expect(recorded.exchange?.codeVerifier).toBeUndefined();
  });

  it("answers 404 for an unknown service", async () => {
    const response = await handler(
      new Request(`${origin}/api/auth/tidal/start`),
    );

    expect(response.status).toBe(404);
  });

  it("answers 404 for a service whose flag is off", async () => {
    handler = makeHandler({
      services: [fakeService("lastfm", { auth: makeProvider(recorded) })],
      flags: disabled("lastfm"),
    });

    const response = await handler(
      new Request(`${origin}/api/auth/lastfm/start`),
    );

    expect(response.status).toBe(404);
  });

  it("answers 404 for a service this build does not ship", async () => {
    handler = makeHandler({ services: [] });

    expect((await start()).status).toBe(404);
  });

  it("rejects an unknown intent or access level", async () => {
    expect((await start("?intent=merge")).status).toBe(400);
    expect((await start("?access=admin")).status).toBe(400);
  });

  it("asks a signed-out link or scope upgrade to sign in first", async () => {
    expect(location(await start("?intent=link"))).toBe(
      "/signin?error=signin_required",
    );
    expect(location(await start("?intent=scopes"))).toBe(
      "/signin?error=signin_required",
    );
  });

  it("never requests write scopes at sign-in, even if asked", async () => {
    await start("?access=write");

    expect(recorded.authorize?.scopes).toEqual(["read", "email"]);
    expect(recorded.authorize?.forceConsent).toBe(false);
  });

  it("keeps a local development origin instead of bouncing to production", async () => {
    // The link/scopes session cookie lives on the host the user browses, so a
    // worktree's port must not be rewritten to PUBLIC_ORIGIN.
    handler = makeLocalHandler();

    const response = await handler(
      new Request(`${localOrigin}/api/auth/spotify/start`),
    );

    expect(location(response).startsWith(`${providerOrigin}/authorize?`)).toBe(
      true,
    );
    expect(recorded.authorize?.redirectUri).toBe(
      `${localOrigin}/account/stats/callback`,
    );
  });

  it("limits starts per address before writing a state row", async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await startFrom("203.0.113.7")).status).toBe(302);
    }

    expect(startStateCount()).toEqual({ count: 20 });

    // The twenty-first is refused before `states.create` runs, so a spray
    // cannot grow the table.
    const blocked = await startFrom("203.0.113.7");

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(startStateCount()).toEqual({ count: 20 });

    // One address exhausting its window must not lock out another.
    expect((await startFrom("203.0.113.8")).status).toBe(302);
  });

  it("bounces a non-canonical production origin once, before writing a state", async () => {
    const alias = "https://spotistats.example";

    const response = await handler(
      new Request(`${alias}/api/auth/spotify/start?return=/overview`),
    );

    expect(location(response)).toBe(
      `${origin}/api/auth/spotify/start?return=%2Foverview&resumed=1`,
    );
    expect(recorded.authorize).toBeUndefined();
    expect(
      test.database.prepare("SELECT COUNT(*) AS count FROM oauth_states").get(),
    ).toEqual({ count: 0 });
  });
});

describe("signin callback", () => {
  it("creates the account, a private profile, the identity and a session", async () => {
    const response = await signIn("?return=/overview&tz=Europe/London");

    expect(response.status).toBe(302);
    expect(location(response)).toBe("/overview");

    const cookie = cookieOf(response);

    expect(cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly/);
    expect(response.headers.get("set-cookie")).toMatch(/Secure/);
    expect(response.headers.get("set-cookie")).toMatch(/SameSite=Lax/);
    expect(response.headers.get("set-cookie")).toMatch(/Max-Age=2592000/);
    // The nonce is consumed with its state.
    expect(response.headers.get("set-cookie")).toMatch(/ss_oauth=;/);
    expect(response.headers.get("set-cookie")).toMatch(
      /ss_oauth=; Path=\/account\/stats\/callback/,
    );

    const created = accounts();

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      displayName: "Ada Lovelace",
      avatarUrl: "https://example.test/ada.png",
      timezone: "Europe/London",
    });

    const profile = test.database
      .prepare(
        "SELECT is_public AS isPublic, username, avatar_service AS avatarService FROM profiles WHERE account_id = ?",
      )
      .get(created[0]?.id ?? "") as {
      isPublic: number;
      username: string | null;
      avatarService: string | null;
    };

    // The new profile publishes the picture its sign-in provider supplied.
    expect(profile).toEqual({
      isPublic: 0,
      username: null,
      avatarService: "spotify",
    });

    const linked = identities();

    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      accountId: created[0]?.id,
      service: "spotify",
      externalUserId: "provider-user",
      scopes: "read email",
    });
    // Tokens are sealed, never stored as the provider returned them.
    expect(linked[0]?.accessTokenEnc).toMatch(/^v1\./);
    expect(linked[0]?.accessTokenEnc).not.toContain("access-code-1");
    expect(linked[0]?.refreshTokenEnc).toMatch(/^v1\./);

    const hash = await Effect.runPromise(sha256Hex(cookie));
    const stored = sessions();

    expect(stored).toEqual([{ id: hash, accountId: created[0]?.id }]);
    // The state is single use, so it is gone after the callback.
    expect(
      test.database.prepare("SELECT COUNT(*) AS count FROM oauth_states").get(),
    ).toEqual({ count: 0 });
  });

  it("turns product updates on for a new account", async () => {
    await signIn();

    const row = test.database
      .prepare(
        "SELECT marketing_emails AS marketingEmails FROM profiles WHERE account_id = ?",
      )
      .get(accounts()[0]?.id ?? "");

    expect(row).toEqual({ marketingEmails: 1 });
  });

  it("defaults the contact email from the provider at sign-up", async () => {
    await signIn();

    const accountId = accounts()[0]?.id ?? "";

    expect(contactEmail(accountId)).toEqual({
      contactEmail: "ada@example.test",
      contactEmailVerified: 0,
    });
  });

  it("keeps the provider's verification when it vouches for the address", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            identity: () =>
              Effect.succeed({
                externalUserId: "provider-user",
                displayName: "Ada Lovelace",
                email: "ada@example.test",
                emailVerified: true,
                avatarUrl: null,
              }),
          }),
        }),
      ],
    });

    await signIn();

    expect(contactEmail(accounts()[0]?.id ?? "")).toEqual({
      contactEmail: "ada@example.test",
      contactEmailVerified: 1,
    });
  });

  it("fills a missing contact email when an existing account signs in", async () => {
    insertAccount("account-existing");
    insertProfile("account-existing");
    insertIdentity("identity-existing", "account-existing");

    await signIn();

    expect(contactEmail("account-existing")?.contactEmail).toBe(
      "ada@example.test",
    );
  });

  it("does not replace the contact email an account already chose", async () => {
    insertAccount("account-existing");
    insertProfile("account-existing", "chosen@example.test");
    insertIdentity("identity-existing", "account-existing");

    await signIn();

    expect(contactEmail("account-existing")).toEqual({
      contactEmail: "chosen@example.test",
      contactEmailVerified: 0,
    });
  });

  it("starts a new profile without an avatar when the provider has none", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            identity: () =>
              Effect.succeed({
                externalUserId: "provider-user",
                displayName: "Ada Lovelace",
                email: "ada@example.test",
                avatarUrl: null,
              }),
          }),
        }),
      ],
    });

    await signIn();

    expect(profileAvatar(accounts()[0]?.id ?? "")).toEqual({
      avatarService: null,
    });
  });

  it("does not replace the avatar an existing profile chose", async () => {
    insertAccount("account-existing");
    insertProfile("account-existing");
    test.database
      .prepare(
        "UPDATE profiles SET avatar_service = 'lastfm' WHERE account_id = 'account-existing'",
      )
      .run();
    insertIdentity("identity-existing", "account-existing");

    await signIn();

    expect(profileAvatar("account-existing")).toEqual({
      avatarService: "lastfm",
    });
  });

  it("leaves the contact email empty when the provider has none", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            identity: () =>
              Effect.succeed({
                externalUserId: "provider-user",
                displayName: "Ada Lovelace",
                email: null,
                avatarUrl: null,
              }),
          }),
        }),
      ],
    });

    await signIn();

    expect(contactEmail(accounts()[0]?.id ?? "")).toEqual({
      contactEmail: null,
      contactEmailVerified: 0,
    });
  });

  it("accepts a provider that returns its code as token", async () => {
    // Last.fm's web auth hands the exchange value back as `token` rather than
    // the OAuth-standard `code`.
    const state = await begin();

    const response = await callback(`?token=lastfm-token&state=${state}`);

    expect(response.status).toBe(302);
    expect(recorded.exchange).toMatchObject({ code: "lastfm-token" });
  });

  it("signs in on Spotify's registered legacy callback path", async () => {
    const state = await begin();

    const response = await handler(
      new Request(
        `${origin}/account/stats/callback?code=code-1&state=${state}`,
        {
          headers: {
            cookie: `${oauthCookieNameFor(state)}=${oauthNonce}`,
          },
        },
      ),
    );

    expect(response.status).toBe(302);
    expect(location(response)).toBe("/");
    expect(accounts()).toHaveLength(1);
    // The exchange must send back the URI Spotify redirected to; the provider
    // rejects a code redeemed against a different one.
    expect(recorded.exchange?.redirectUri).toBe(
      `${origin}/account/stats/callback`,
    );
  });

  it("signs an existing identity into its own account", async () => {
    insertAccount("account-existing");
    insertIdentity("identity-existing", "account-existing", {
      scopes: "read",
    });

    const response = await signIn();

    expect(accounts()).toHaveLength(1);
    expect(location(response)).toBe("/");
    expect(sessions()[0]?.accountId).toBe("account-existing");
    // The provider's fresh tokens replace the stored ones.
    expect(identities()[0]?.accessTokenEnc).toMatch(/^v1\./);
    expect(identities()[0]?.scopes).toBe("read email");
  });

  it("drops Secure from the session cookie on plain-http localhost only", async () => {
    handler = makeLocalHandler();

    const startResponse = await handler(
      new Request(`${localOrigin}/api/auth/spotify/start`),
    );
    const nonce = oauthCookieOf(startResponse);
    const state = stateOf(startResponse);

    // Safari refuses a Secure cookie over http, so local sign-in would fail
    // silently there; the attribute is unchanged everywhere else.
    expect(startResponse.headers.get("set-cookie")).not.toMatch(/Secure/);

    const response = await handler(
      new Request(
        `${localOrigin}/api/auth/spotify/callback?code=code-1&state=${state}`,
        { headers: { cookie: `${oauthCookieNameFor(state)}=${nonce}` } },
      ),
    );

    const cookie = response.headers.get("set-cookie") ?? "";

    expect(cookie).toMatch(/ss_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/);
  });

  it("brings a connection that needed re-authorisation back to active", async () => {
    insertAccount("account-existing");
    insertIdentity("identity-existing", "account-existing", {
      status: "reauth_required",
      lastError: "The refresh token was rejected.",
    });

    await signIn();

    expect(
      test.database
        .prepare(
          "SELECT status, last_error AS lastError FROM identities WHERE id = 'identity-existing'",
        )
        .get(),
    ).toEqual({ status: "active", lastError: null });
  });

  it("falls back to the email's local part when the provider has no name", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            identity: () =>
              Effect.succeed({
                externalUserId: "provider-user",
                displayName: null,
                email: "ada@example.test",
                avatarUrl: null,
              }),
          }),
        }),
      ],
    });

    await signIn();

    expect(accounts()[0]?.displayName).toBe("ada");
  });

  it("falls back to UTC for an unknown timezone", async () => {
    await signIn("?tz=Mars/Olympus");

    expect(accounts()[0]?.timezone).toBe("UTC");
  });

  it("keeps the home page when the return path leaves the origin", async () => {
    const response = await signIn("?return=//evil.test");

    expect(location(response)).toBe("/");
  });

  it("replays Apple's form_post as a GET that carries the nonce", async () => {
    const state = await begin();
    const posted = await callback("", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: "code-1", state }).toString(),
    });

    // A Lax cookie is never sent on a cross-site POST. The 303 is a
    // same-origin GET navigation, which is where the nonce arrives.
    expect(posted.status).toBe(303);
    expect(accounts()).toHaveLength(0);

    const replay = location(posted);

    expect(replay.startsWith("/api/auth/spotify/callback?")).toBe(true);

    const response = await follow(replay);

    expect(response.status).toBe(302);
    expect(location(response)).toBe("/");
    expect(accounts()).toHaveLength(1);
    expect(recorded.exchange?.code).toBe("code-1");
    expect(recorded.exchange?.redirectUri).toBe(
      `${origin}/account/stats/callback`,
    );
  });
});

describe("link callback", () => {
  it("attaches a new identity to the signed-in account", async () => {
    insertAccount("account-a");
    insertProfile("account-a");
    const token = await signInAs("account-a");

    const state = await begin(
      "?intent=link&return=/settings/connections",
      `ss_session=${token}`,
    );

    expect(stateRow(state)?.accountId).toBe("account-a");

    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(location(response)).toBe("/settings/connections");
    expect(accounts()).toHaveLength(1);
    expect(identities()).toEqual([
      expect.objectContaining({
        accountId: "account-a",
        externalUserId: "provider-user",
      }),
    ]);
    // Linking never signs in: no new session row.
    expect(sessions()).toHaveLength(1);
    // A provider linked later can supply the address an earlier one omitted.
    expect(contactEmail("account-a")?.contactEmail).toBe("ada@example.test");
  });

  it("refreshes the tokens of an identity already on this account", async () => {
    insertAccount("account-a");
    insertIdentity("identity-a", "account-a", { scopes: "read" });
    const token = await signInAs("account-a");

    const state = await begin("?intent=link", `ss_session=${token}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(location(response)).toBe("/");
    expect(identities()).toHaveLength(1);
    expect(identities()[0]?.scopes).toBe("read email");
  });

  it("offers a signed merge when the identity belongs to another account", async () => {
    insertAccount("account-a");
    insertAccount("account-b");
    insertIdentity("identity-b", "account-b");
    const token = await signInAs("account-a");

    const state = await begin("?intent=link", `ss_session=${token}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    const redirect = location(response);

    expect(redirect.startsWith("/settings/connections/merge?offer=")).toBe(
      true,
    );

    const offer = new URL(`${origin}${redirect}`).searchParams.get("offer");

    expect(offer).not.toBeNull();

    const verified = await Effect.runPromise(
      verifyMergeOffer(tokenKey, offer ?? "", clock.now),
    );

    expect(verified).toMatchObject({
      survivorAccountId: "account-a",
      mergedAccountId: "account-b",
    });
    // Nothing moved yet: the merge screen posts the offer back to T22.
    expect(identities()[0]?.accountId).toBe("account-b");
    expect(accounts()).toHaveLength(2);
  });
});

describe("scopes callback", () => {
  it("upgrades the stored scopes and returns to the caller", async () => {
    insertAccount("account-a");
    insertIdentity("identity-a", "account-a", { scopes: "read" });
    const token = await signInAs("account-a");

    const state = await begin(
      "?intent=scopes&access=write&return=/settings/connections",
      `ss_session=${token}`,
    );

    expect(stateRow(state)?.requestedScopes).toBe("read email write");
    expect(recorded.authorize?.forceConsent).toBe(true);

    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(location(response)).toBe("/settings/connections");
    expect(identities()[0]?.scopes).toBe("read email");
  });

  it("records the requested scopes when the provider reports none", async () => {
    insertAccount("account-a");
    insertIdentity("identity-a", "account-a", { scopes: "read" });
    const token = await signInAs("account-a");

    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            exchangeCode: () =>
              Effect.succeed({
                accessToken: "access",
                refreshToken: "refresh",
                expiresInMs: 3_600_000,
                scopes: [],
              }),
          }),
        }),
      ],
    });

    const state = await begin(
      "?intent=scopes&access=write",
      `ss_session=${token}`,
    );

    await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(identities()[0]?.scopes).toBe("read email write");
  });

  it("refuses a connection that is not linked", async () => {
    insertAccount("account-a");
    const token = await signInAs("account-a");

    const state = await begin("?intent=scopes", `ss_session=${token}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(location(response)).toBe("/signin?error=not_connected");
  });

  it("refuses another account's connection without offering a merge", async () => {
    insertAccount("account-a");
    insertAccount("account-b");
    insertIdentity("identity-b", "account-b");
    const token = await signInAs("account-a");

    const state = await begin("?intent=scopes", `ss_session=${token}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${token}` },
    });

    expect(location(response)).toBe("/signin?error=account_mismatch");
    expect(identities()[0]?.accountId).toBe("account-b");
  });
});

describe("state binding", () => {
  it("refuses a signin callback from a browser without the nonce", async () => {
    const state = await begin();

    const response = await callback(`?code=code-1&state=${state}`, {}, null);

    expect(location(response)).toBe("/signin?error=state_mismatch");
    expect(accounts()).toHaveLength(0);
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "ss_session=",
    );
  });

  it("refuses a signin callback whose nonce belongs to another flow", async () => {
    const state = await begin();

    const response = await callback(
      `?code=code-1&state=${state}`,
      {},
      "another-flow",
    );

    expect(location(response)).toBe("/signin?error=state_mismatch");
    expect(accounts()).toHaveLength(0);
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "ss_session=",
    );
  });

  it("refuses a provider-error callback from another browser", async () => {
    const state = await begin();

    const response = await callback(
      `?error=access_denied&state=${state}`,
      {},
      null,
    );

    expect(location(response)).toBe("/signin?error=state_mismatch");
    // Consumed either way, so the flow has to be restarted.
    expect(stateRow(state)).toBeUndefined();
  });

  it("does not attach a link when the browser never started it", async () => {
    insertAccount("account-a");
    const token = await signInAs("account-a");

    const state = await begin("?intent=link", `ss_session=${token}`);
    const response = await callback(
      `?code=code-1&state=${state}`,
      { headers: { cookie: `ss_session=${token}` } },
      null,
    );

    expect(location(response)).toBe("/signin?error=state_mismatch");
    expect(identities()).toHaveLength(0);
  });

  it("does not attach a link when the browser is signed in as someone else", async () => {
    insertAccount("account-a");
    insertAccount("account-b");
    const tokenA = await signInAs("account-a");
    const tokenB = await signInAs("account-b");

    const state = await begin("?intent=link", `ss_session=${tokenA}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${tokenB}` },
    });

    expect(location(response)).toBe("/signin?error=account_mismatch");
    expect(identities()).toHaveLength(0);
  });

  it("does not attach a link when the session has gone", async () => {
    insertAccount("account-a");
    const token = await signInAs("account-a");

    const state = await begin("?intent=link", `ss_session=${token}`);
    const response = await callback(`?code=code-1&state=${state}`);

    expect(location(response)).toBe("/signin?error=signin_required");
    expect(identities()).toHaveLength(0);
  });

  it("does not upgrade scopes for another account's session", async () => {
    insertAccount("account-a");
    insertAccount("account-b");
    insertIdentity("identity-a", "account-a", { scopes: "read" });
    const tokenA = await signInAs("account-a");
    const tokenB = await signInAs("account-b");

    const state = await begin("?intent=scopes", `ss_session=${tokenA}`);
    const response = await callback(`?code=code-1&state=${state}`, {
      headers: { cookie: `ss_session=${tokenB}` },
    });

    expect(location(response)).toBe("/signin?error=account_mismatch");
    expect(identities()[0]?.scopes).toBe("read");
  });
});

describe("callback failures", () => {
  it("reports a replayed state as expired", async () => {
    const state = await begin();

    await callback(`?code=code-1&state=${state}`);

    const replay = await callback(`?code=code-1&state=${state}`);

    expect(location(replay)).toBe("/signin?error=expired");
    expect(accounts()).toHaveLength(1);
  });

  it("reports an expired state as expired", async () => {
    const state = await begin();

    clock.now += 600_001;

    const response = await callback(`?code=code-1&state=${state}`);

    expect(location(response)).toBe("/signin?error=expired");
    expect(accounts()).toHaveLength(0);
  });

  it("reports a missing state as a mismatch", async () => {
    const response = await callback("?code=code-1");

    expect(location(response)).toBe("/signin?error=state_mismatch");
  });

  it("reports a state minted for another service as a mismatch", async () => {
    test.database
      .prepare(
        "INSERT INTO oauth_states (id, service, intent, requested_scopes, return_to, created_at, expires_at) VALUES ('cross-service', 'lastfm', 'signin', 'read', '/', ?, ?)",
      )
      .run(clock.now, clock.now + 600_000);

    const response = await callback("?code=code-1&state=cross-service");

    expect(location(response)).toBe("/signin?error=state_mismatch");
    expect(
      test.database
        .prepare("SELECT COUNT(*) AS count FROM oauth_states")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("reports a missing code", async () => {
    const state = await begin();
    const response = await callback(`?state=${state}`);

    expect(location(response)).toBe("/signin?error=missing_code");
  });

  it("maps a cancelled consent screen to access_denied and burns the state", async () => {
    const state = await begin();
    const response = await callback(`?error=access_denied&state=${state}`);

    expect(location(response)).toBe("/signin?error=access_denied");
    expect(accounts()).toHaveLength(0);
    expect(
      test.database
        .prepare("SELECT COUNT(*) AS count FROM oauth_states")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("maps a provider outage to unavailable", async () => {
    const state = await begin();
    const response = await callback(
      `?error=temporarily_unavailable&state=${state}`,
    );

    expect(location(response)).toBe("/signin?error=unavailable");
  });

  it("maps a rejected code exchange to a token expiry", async () => {
    handler = makeHandler({
      services: [
        fakeService("spotify", {
          auth: makeProvider(recorded, {
            exchangeCode: () =>
              Effect.fail(
                new ServiceUnauthorized({
                  service: "spotify",
                  message: "invalid_grant",
                }),
              ),
          }),
        }),
      ],
    });

    const state = await begin();
    const response = await callback(`?code=code-1&state=${state}`);

    expect(location(response)).toBe("/signin?error=token_expired");
    expect(accounts()).toHaveLength(0);
  });

  it("answers 404 on the callback of a disabled service", async () => {
    handler = makeHandler({
      services: [fakeService("lastfm", { auth: makeProvider(recorded) })],
      flags: disabled("lastfm"),
    });

    const response = await handler(
      new Request(`${origin}/api/auth/lastfm/callback?code=code-1&state=whatever`),
    );

    expect(response.status).toBe(404);
  });

  it("answers 405 for a method a route does not serve", async () => {
    const startPost = await handler(
      new Request(`${origin}/api/auth/spotify/start`, { method: "POST" }),
    );

    expect(startPost.status).toBe(405);
  });
});

describe("oauth nonce cookie", () => {
  const state = "A".repeat(43);

  it("is scoped to each service's callback path, so the callback receives it", () => {
    // Spotify's redirect URI is its pre-rebuild path outside /api/auth; a
    // cookie fixed to /api/auth never reached it and every sign-in expired.
    expect(oauthCookie("spotify", state, "n", true)).toContain(
      "Path=/account/stats/callback",
    );
    expect(oauthCookie("lastfm", state, "n", true)).toContain(
      "Path=/api/auth/lastfm/callback",
    );
    expect(clearOAuthCookie("spotify", state, true)).toContain(
      "Path=/account/stats/callback",
    );
  });

  it("names the nonce cookie by state so parallel sign-ins cannot collide", async () => {
    const first = await start();
    const second = await start();
    const firstState = stateOf(first);
    const secondState = stateOf(second);
    const firstNonce = oauthCookieOf(first);
    const secondNonce = oauthCookieOf(second);

    expect(firstState).not.toBe(secondState);
    expect(oauthCookieNameFor(firstState)).not.toBe(
      oauthCookieNameFor(secondState),
    );

    // The browser still holds both cookies; the first tab's callback finds
    // its own nonce after the second tab started its flow.
    const response = await callback(
      `?code=code-1&state=${firstState}`,
      {
        headers: {
          cookie: `${oauthCookieNameFor(firstState)}=${firstNonce}; ${oauthCookieNameFor(secondState)}=${secondNonce}`,
        },
      },
      null,
    );

    expect(location(response)).toBe("/");
  });

  it("still accepts a callback started before state-keyed cookies deployed", async () => {
    const response = await start();
    const state = stateOf(response);
    const nonce = oauthCookieOf(response);

    const callbackResponse = await callback(
      `?code=code-1&state=${state}`,
      { headers: { cookie: `${oauthCookieName}=${nonce}` } },
      null,
    );

    expect(location(callbackResponse)).toBe("/");
  });
});
