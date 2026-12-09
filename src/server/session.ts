import { Context, Effect, Layer } from "effect";

import { UpstreamError } from "~/api";

import { randomToken, sha256Hex } from "./crypto";
import { Accounts, type Account } from "./db/accounts";
import { Sessions, type Session as SessionRow } from "./db/sessions";

/**
 * Sessions: the server side of the `ss_session` cookie (ARCHITECTURE §5).
 *
 * The cookie carries 32 random bytes; D1 stores only their SHA-256, so a dump
 * of the database cannot be replayed as a signed-in browser. A session lives
 * for a rolling 30 days; reads are per request, but both writes are guarded so
 * the session rolls and the account records activity at most once an hour.
 */

/** The cookie's name, used by the API and by sign-in (T11). */
export const sessionCookieName = "ss_session";

/** A rolling 30 days, for both the row and the cookie's `Max-Age`. */
export const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;

/**
 * The cookie attributes from ARCHITECTURE §5. Sign-in sets this cookie and
 * logout expires it; keeping both in one place stops the two from drifting.
 */
export const sessionCookieOptions = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  maxAge: sessionLifetimeMs,
} as const;

/** The attributes without a lifetime, for expiring the cookie on logout. */
export const sessionExpiryOptions = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax",
} as const;

/**
 * Hashes a token with the session layer's declared outage.
 *
 * A WebCrypto fault is a platform failure, not a bad cookie; the cause goes to
 * the log and the caller reports that the session could not be read.
 */
const digest = (value: string): Effect.Effect<string, UpstreamError> =>
  sha256Hex(value).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`Could not hash a session token: ${error.message}`),
    ),
    Effect.mapError(
      () =>
        new UpstreamError({
          service: "crypto",
          message: "The session could not be prepared.",
          status: null,
        }),
    ),
  );

/**
 * A token is exactly 32 random bytes as unpadded base64url. Checking the shape
 * before hashing keeps junk cookies from costing a digest, and a token of the
 * wrong length can never name a stored session.
 */
const sessionTokenPattern = /^[A-Za-z0-9_-]{43}$/;

/**
 * The two header shapes a request can expose.
 *
 * A native `Request` has a `Headers` object with `get`; effect/http (which
 * the API handlers receive) hands over a lowercase record. Supporting both
 * lets callers pass the request they already hold instead of rebuilding one.
 */
export type SessionHeaders =
  | { readonly get: (name: string) => string | null }
  | Readonly<Record<string, string | undefined>>;

/** The cookie-bearing part of a request. */
export interface SessionRequest {
  readonly headers: SessionHeaders;
}

const hasHeaderGetter = (
  headers: SessionHeaders,
): headers is { readonly get: (name: string) => string | null } =>
  typeof (headers as { readonly get?: unknown }).get === "function";

/** Reads one header from either a native `Headers` or a plain record. */
const headerValue = (headers: SessionHeaders, name: string): string | null => {
  if (hasHeaderGetter(headers)) return headers.get(name);

  return headers[name] ?? null;
};

/** Reads one cookie out of a `Cookie` header without decoding the values. */
const cookieValue = (header: string, name: string): string | null => {
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");

    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;

    return part.slice(separator + 1).trim();
  }

  return null;
};

/**
 * The raw session token on the request, or `null`.
 *
 * The value is returned unvalidated so logout can clear a cookie this build no
 * longer recognises; `resolve` validates the shape before hashing it.
 */
export const readSessionToken = (request: SessionRequest): string | null => {
  const header = headerValue(request.headers, "cookie");

  if (header === null) return null;

  return cookieValue(header, sessionCookieName);
};

/** A live session and the account it belongs to. */
export interface SessionResolution {
  readonly account: Account;
  /** The row as the request sees it, with a rolled expiry when it rolled. */
  readonly session: SessionRow;
}

/** A freshly created session plus the token that belongs in the cookie. */
export interface CreatedSession {
  readonly session: SessionRow;
  /** Unhashed base64url; only this value goes to the browser. */
  readonly token: string;
}

export interface SessionService {
  /** Starts a session for an account; the caller sets the cookie. */
  readonly create: (
    accountId: string,
    userAgent: string | null,
  ) => Effect.Effect<CreatedSession, UpstreamError>;
  /** The account behind the request's cookie, or `null` when unauthorised. */
  readonly resolve: (
    request: SessionRequest,
  ) => Effect.Effect<SessionResolution | null, UpstreamError>;
  /** Ends the session named by a cookie token; false when it had already gone. */
  readonly destroy: (token: string) => Effect.Effect<boolean, UpstreamError>;
}

const make = (now: () => number) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const sessions = yield* Sessions;

    const create = (accountId: string, userAgent: string | null) =>
      Effect.gen(function* () {
        const at = now();
        const token = randomToken();
        const session = yield* sessions.create(
          {
            id: yield* digest(token),
            accountId,
            expiresAt: at + sessionLifetimeMs,
            userAgent,
          },
          at,
        );

        return { session, token } satisfies CreatedSession;
      });

    const resolve = (request: SessionRequest) =>
      Effect.gen(function* () {
        const token = readSessionToken(request);

        if (token === null || !sessionTokenPattern.test(token)) return null;

        const at = now();
        const session = yield* sessions.byId(yield* digest(token), at);

        if (session === null) return null;

        // A soft-deleted account keeps its rows for the sweep, but must never
        // resolve a session again (Accounts.byId already hides it).
        const account = yield* accounts.byId(session.accountId);

        if (account === null) return null;

        // Both writes are guarded to once an hour by SQL, so a burst of
        // requests costs no writes. The session rolls on its own last-seen time
        // rather than the account's: another device must not hold it back.
        yield* accounts.touchLastSeen(account.id, at);

        const rolled = yield* sessions.touch(
          session.id,
          at,
          at + sessionLifetimeMs,
        );

        return {
          account,
          session: rolled
            ? { ...session, lastSeenAt: at, expiresAt: at + sessionLifetimeMs }
            : session,
        } satisfies SessionResolution;
      });

    const destroy = (token: string) =>
      Effect.gen(function* () {
        if (!sessionTokenPattern.test(token)) return false;

        return yield* sessions.remove(yield* digest(token));
      });

    return { create, resolve, destroy } satisfies SessionService;
  });

export class Session extends Context.Service<Session, SessionService>()(
  "spotistats/Session",
) {
  static readonly make = make;

  static readonly layer = Layer.effect(this, this.make(() => Date.now()));

  /** A layer with an injectable clock, so expiry and rolling are testable. */
  static readonly layerWithClock = (now: () => number) =>
    Layer.effect(this, this.make(now));
}
