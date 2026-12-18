import { Effect, Layer } from "effect";

import { UpstreamError, type ServiceId } from "~/api";

import {
  constantTimeEqual,
  encryptToken,
  randomToken,
  sha256Base64Url,
  sha256Hex,
  type CryptoKeyInvalid,
  type CryptoOperationFailed,
} from "../crypto";
import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import {
  Identities,
  type IdentitiesService,
  type Identity,
  type NewIdentity,
} from "../db/identities";
import { OAuthStates } from "../db/oauthStates";
import { Profiles, type ProfilesService } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { Flags, type FlagsSource } from "../flags";
import type {
  MusicService,
  ServiceIdentity,
} from "../services/MusicService";
import { isServiceId } from "../services/model";
import { MusicServices } from "../services/registry";
import { createRateLimiter, type RateLimiter } from "../rateLimit";
import {
  Session,
  sessionCookieName,
  sessionCookieOptions,
} from "../session";
import { createMergeOffer } from "./mergeOffer";
import {
  decideAuthOutcome,
  displayNameFor,
  failureReason,
  isAccessLevel,
  isAuthIntent,
  normalizeTimezone,
  providerErrorReason,
  sanitizeReturnTo,
  signinErrorLocation,
  type AuthFailure,
} from "./outcome";

/**
 * The generic OAuth routes (ARCHITECTURE §5, T11).
 *
 * `start` stores a single-use state row and sends the browser to the provider;
 * `callback` consumes it, exchanges the code and follows the outcome table in
 * `outcome.ts`. Each service supplies only its `OAuthProvider`; the account,
 * identity, profile and session work is the same for all five.
 *
 * These are raw `Request`/`Response` handlers rather than endpoints on the
 * `HttpApi`: they answer with redirects and `Set-Cookie`, and Apple posts its
 * callback as a cross-site form, which the JSON contract cannot express.
 */

/** How long the browser may sit on the provider's consent screen. */
export const stateLifetimeMs = 10 * 60 * 1000;

/** Marks the hop to the canonical origin, so it is taken at most once. */
const resumedParam = "resumed";

/**
 * The per-browser nonce that ties a state row to the browser that started the
 * flow. It is scoped to the service's callback path so no other request
 * carries it. That path differs per service (Spotify's is its pre-rebuild
 * redirect URI, outside `/api/auth`), so the cookie path follows
 * `callbackPath`: a fixed `/api/auth` path never reached Spotify's callback,
 * and every Spotify sign-in failed as expired.
 *
 * Each flow gets its own cookie for its state value. A single cookie per
 * service let two tabs starting the same service overwrite each other, so one
 * tab came back without its nonce and failed as a state mismatch.
 */
export const oauthCookieName = "ss_oauth";

/** A generated state is base64url of 32 random bytes, so 43 url-safe chars. */
const stateToken = /^[A-Za-z0-9_-]{43}$/;

/** The cookie holding the nonce for a flow, or null for a malformed state. */
export const oauthCookieNameFor = (state: string | null): string | null =>
  state !== null && stateToken.test(state)
    ? `${oauthCookieName}_${state}`
    : null;

const oauthCookieMaxAgeSeconds = stateLifetimeMs / 1000;

const noStore = { "cache-control": "no-store" } as const;

export interface AuthRoute {
  readonly service: ServiceId;
  readonly action: "start" | "callback";
}

const authPath = /^\/api\/auth\/([^/]+)\/(start|callback)\/?$/;

/**
 * Spotify's registered redirect URI is the one the pre-rebuild app used, so
 * existing users can sign in on cutover day without a change in Spotify's
 * dashboard. Every other provider is registered against the generic path.
 */
const spotifyLegacyCallbackPath = "/account/stats/callback";

/** Where a provider sends the browser back to; the redirect URI's path. */
export const callbackPath = (service: ServiceId): string =>
  service === "spotify"
    ? spotifyLegacyCallbackPath
    : `/api/auth/${service}/callback`;

/**
 * Parses a start or callback path, rejecting unknown services.
 *
 * Spotify's registered redirect URI keeps its own path, so it maps to the
 * Spotify callback too.
 */
export const parseAuthPath = (pathname: string): AuthRoute | null => {
  if (pathname.replace(/\/$/, "") === spotifyLegacyCallbackPath) {
    return { service: "spotify", action: "callback" };
  }

  const match = authPath.exec(pathname);
  const service = match?.[1];
  const action = match?.[2];

  if (!service || !action || !isServiceId(service)) return null;
  if (action !== "start" && action !== "callback") return null;

  return { service, action };
};

/** The inputs the routes cannot read from the Effect context. */
export interface AuthRoutesOptions {
  readonly db: D1Database;
  /** The services this build ships; the registry applies their flags. */
  readonly services: readonly MusicService[];
  readonly flags: FlagsSource;
  /** `TOKEN_ENCRYPTION_KEY`, for sealing tokens and signing merge offers. */
  readonly tokenKey: string;
  /** The origin whose redirect URIs are registered with the providers. */
  readonly publicOrigin: string;
  /** Injected in tests so expiry and rolling need no fake timers. */
  readonly now?: () => number;
  /** Injected in tests so the per-address window starts from a known clock. */
  readonly rateLimit?: RateLimiter;
}

interface AuthContext {
  readonly tokenKey: string;
  readonly publicOrigin: string;
  readonly services: readonly MusicService[];
  readonly flags: FlagsSource;
  readonly now: () => number;
  readonly rateLimit: RateLimiter;
}

/**
 * Starting a sign-in writes a state row before the provider is even reached,
 * so an anonymous script could fill D1. Twenty a minute per address matches
 * the username lookup; the isolate-local limiter becomes the platform's
 * rate-limit binding at P0.4.
 */
const startRateLimit = { limit: 20, windowMs: 60_000 } as const;

/** The isolate's window. Tests inject their own so they never share counts. */
const startLimiter = createRateLimiter(startRateLimit);

const notFound = (): Response =>
  new Response("Not Found", { status: 404, headers: noStore });

const badRequest = (): Response =>
  new Response("Bad Request", { status: 400, headers: noStore });

const methodNotAllowed = (allow: string): Response =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { ...noStore, allow },
  });

const tooManyRequests = (retryAfterMs: number): Response =>
  new Response("Too Many Requests", {
    status: 429,
    headers: {
      ...noStore,
      "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
    },
  });

const redirect = (location: string): Response =>
  new Response(null, { status: 302, headers: { location, ...noStore } });

/**
 * Turns a WebCrypto platform failure into the route's declared outage.
 *
 * A digest or seal failure is not something the visitor can fix, and its text
 * can name internals, so it is logged and answered with the action only.
 */
const cryptoFailure = (action: string) => (error: CryptoOperationFailed) =>
  Effect.gen(function* () {
    yield* Effect.logWarning(`${action}: ${error.message}`);

    return yield* new UpstreamError({
      service: "crypto",
      message: action,
      status: null,
    });
  });

/** Hashes with the route's declared outage instead of leaking the cause. */
const digest = <A>(
  effect: Effect.Effect<A, CryptoOperationFailed>,
  action: string,
): Effect.Effect<A, UpstreamError> =>
  effect.pipe(Effect.catchTag("CryptoOperationFailed", cryptoFailure(action)));

/** Seals a token; a platform fault becomes the same declared outage. */
const seal = (
  tokenKey: string,
  value: string,
): Effect.Effect<string, CryptoKeyInvalid | UpstreamError> =>
  encryptToken(tokenKey, value).pipe(
    Effect.catchTag(
      "CryptoOperationFailed",
      cryptoFailure("The token could not be stored."),
    ),
  );

/**
 * Whether the session cookie may carry `Secure`.
 *
 * Safari refuses a Secure cookie set over plain http, so a local sign-in at
 * http://localhost would silently fail there. Every deployed origin is https,
 * where the attribute stays on; only a local http origin drops it.
 */
const cookieSecure = (request: Request): boolean => {
  const url = new URL(request.url, "http://localhost");

  return !(
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
};

/** The `ss_session` cookie as a raw `Set-Cookie` value. */
const sessionCookie = (token: string, secure: boolean): string => {
  const attributes = [
    `${sessionCookieName}=${token}`,
    `Path=${sessionCookieOptions.path}`,
  ];

  if (sessionCookieOptions.httpOnly) attributes.push("HttpOnly");
  if (secure && sessionCookieOptions.secure) attributes.push("Secure");

  attributes.push(
    "SameSite=Lax",
    `Max-Age=${Math.floor(sessionCookieOptions.maxAge / 1000)}`,
  );

  return attributes.join("; ");
};

const redirectWithSession = (
  location: string,
  token: string,
  secure: boolean,
): Response => {
  const response = redirect(location);

  response.headers.append("set-cookie", sessionCookie(token, secure));

  return response;
};

/**
 * The browser nonce issued with a state row.
 *
 * The state value travels through the provider and can be copied out of the
 * URL, so on its own it proves nothing about the browser that redeems it. This
 * cookie is only ever readable by the auth routes and only ever set on this
 * origin, which makes "the browser that started the flow" testable at the
 * callback (account-linking and login CSRF).
 *
 * `SameSite=Lax` is enough because a cross-site form post is replayed as a
 * same-origin GET before the callback is processed (see `replayFormPost`).
 */
export const oauthCookie = (
  service: ServiceId,
  state: string,
  nonce: string,
  secure: boolean,
): string =>
  [
    `${oauthCookieNameFor(state) ?? oauthCookieName}=${nonce}`,
    `Path=${callbackPath(service)}`,
    `Max-Age=${oauthCookieMaxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");

/** Removes the state's nonce once it has been redeemed, successfully or not. */
export const clearOAuthCookie = (
  service: ServiceId,
  state: string | null,
  secure: boolean,
): string =>
  [
    `${oauthCookieNameFor(state) ?? oauthCookieName}=`,
    `Path=${callbackPath(service)}`,
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");

/** Removes the pre-state-keyed nonce left by an older flow or deployment. */
const clearLegacyOAuthCookie = (
  service: ServiceId,
  secure: boolean,
): string =>
  [
    `${oauthCookieName}=`,
    `Path=${callbackPath(service)}`,
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");

/**
 * Reads the flow's nonce from the request's cookies.
 *
 * The keyed cookie is the current format. The bare `ss_oauth` cookie is a
 * fallback so a callback started just before a deploy still completes.
 */
const oauthNonce = (request: Request, state: string | null): string | null => {
  const header = request.headers.get("cookie");

  if (header === null) return null;

  const keyed = oauthCookieNameFor(state);
  let legacy: string | null = null;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");

    if (separator === -1) continue;

    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    if (keyed !== null && name === keyed) return value;
    if (name === oauthCookieName) legacy = value;
  }

  return legacy;
};

/** A local origin is the one the user is browsing, port and all. */
const isLocalOrigin = (origin: string): boolean => {
  const url = new URL(origin);

  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
};

/**
 * The origin this hop belongs to.
 *
 * Development worktrees run on arbitrary ports and the link/scopes session
 * cookie must stay on the host the browser is using, so a local origin is kept
 * exactly. Everywhere else the canonical `PUBLIC_ORIGIN` is the one whose
 * redirect URIs are registered (ARCHITECTURE §2).
 */
const originFor = (request: Request, publicOrigin: string): string => {
  const requestOrigin = new URL(request.url).origin;

  return isLocalOrigin(requestOrigin) ? requestOrigin : publicOrigin;
};

/** The same request on the canonical origin, marked so it does not bounce again. */
const canonicalUrl = (request: Request, origin: string): string => {
  const url = new URL(request.url);
  const canonical = new URL(`${origin}${url.pathname}${url.search}`);

  canonical.searchParams.set(resumedParam, "1");

  return canonical.toString();
};

/** Reads a callback's parameters from the query. */
const readParams = (request: Request): URLSearchParams =>
  new URL(request.url, "http://localhost").searchParams;

/**
 * Turns Apple's cross-site `form_post` into a same-origin GET.
 *
 * A Lax cookie is never sent on a cross-site POST, so processing the post
 * directly would fail every Apple callback that carries the nonce. A top-level
 * GET navigation does send it, so the body's parameters are replayed as a GET
 * on this origin and the callback itself only ever runs on a GET.
 */
const replayFormPost = async (request: Request): Promise<Response> => {
  // An unreadable body leaves an empty query, which the callback reports as a
  // state mismatch rather than a crash.
  const body = await request.text().catch(() => "");
  const url = new URL(request.url, "http://localhost");

  for (const [key, value] of new URLSearchParams(body)) {
    url.searchParams.set(key, value);
  }

  return new Response(null, {
    status: 303,
    headers: {
      location: `${url.pathname}${url.search}`,
      ...noStore,
    },
  });
};

/** A service this request may use, or `null` when its flag is off. */
const serviceFor = (
  service: ServiceId,
): Effect.Effect<MusicService | null, never, MusicServices> =>
  Effect.gen(function* () {
    const music = yield* MusicServices;

    return yield* music.get(service).pipe(
      Effect.catchTags({
        ServiceDisabled: () => Effect.succeed(null),
        ServiceNotSupported: () => Effect.succeed(null),
      }),
    );
  });

/**
 * The provider's current profile, with anything it omitted kept from the row.
 *
 * Not every provider returns an avatar or an email on every call, and a null
 * from one of them must not erase what the user already has.
 */
const mergedProfile = (
  existing: Identity | null,
  identity: ServiceIdentity,
) => {
  const email = identity.email ?? existing?.email ?? null;

  return {
    displayName: identity.displayName ?? existing?.displayName ?? null,
    email,
    // The provider only speaks for an address it just returned; a reused row
    // keeps the verification the provider gave it earlier.
    emailVerified:
      identity.email !== null
        ? identity.emailVerified === true
        : existing?.emailVerified === true,
    avatarUrl: identity.avatarUrl ?? existing?.avatarUrl ?? null,
  };
};

interface SealedTokens {
  readonly accessTokenEnc: string;
  readonly refreshTokenEnc: string | null;
  readonly accessExpiresAt: number | null;
  /** The provider's granted scopes, or `null` when it reported none. */
  readonly scopes: string | null;
}

/** The token columns for a fresh link, or an update of an existing one. */
const newIdentity = (
  accountId: string,
  service: ServiceId,
  identity: ServiceIdentity,
  tokens: SealedTokens,
): NewIdentity => ({
  accountId,
  service,
  externalUserId: identity.externalUserId,
  displayName: identity.displayName,
  email: identity.email,
  emailVerified: identity.emailVerified === true,
  avatarUrl: identity.avatarUrl,
  scopes: tokens.scopes ?? "",
  accessTokenEnc: tokens.accessTokenEnc,
  accessExpiresAt: tokens.accessExpiresAt,
  refreshTokenEnc: tokens.refreshTokenEnc,
});

/**
 * Fills an account's missing contact address from the identity it just proved.
 *
 * The repository only writes when the profile has no address, so a user's
 * explicit choice survives a later sign-in or link, and a provider that did
 * not return an email changes nothing.
 */
const defaultContactEmail = (
  profiles: ProfilesService,
  accountId: string,
  identity: { readonly email: string | null; readonly emailVerified?: boolean },
  now: number,
): Effect.Effect<void, UpstreamError> =>
  identity.email === null || identity.email.trim() === ""
    ? Effect.void
    : profiles
        .setContactEmailIfEmpty(
          accountId,
          identity.email,
          identity.emailVerified === true,
          now,
        )
        .pipe(Effect.asVoid);

/**
 * Stores fresh tokens and profile for an identity the user just proved access
 * to, whether by signing in, linking or reconnecting.
 *
 * Proving access is also the fix for a connection marked `reauth_required`
 * (or `revoked`): the provider has just accepted the user, so the connection
 * goes back to `active` with its old error cleared.
 */
const refreshConnectedIdentity = (
  identities: IdentitiesService,
  existing: Identity,
  sealed: SealedTokens,
  profile: ServiceIdentity,
  now: number,
): Effect.Effect<void, UpstreamError> =>
  Effect.gen(function* () {
    yield* identities.updateTokens(existing.id, sealed, now);
    yield* identities.updateProfile(
      existing.id,
      mergedProfile(existing, profile),
      now,
    );

    if (sealed.scopes !== null) {
      yield* identities.updateScopes(existing.id, sealed.scopes, now);
    }

    if (existing.status !== "active") {
      yield* identities.setStatus(existing.id, "active", null, now);
    }
  });

/** `GET /api/auth/:service/start`. */
const start = (
  context: AuthContext,
  request: Request,
  url: URL,
  serviceId: ServiceId,
  sessionAccountId: string | null,
): Effect.Effect<Response, UpstreamError, MusicServices | OAuthStates> =>
  Effect.gen(function* () {
    const intentParam = url.searchParams.get("intent");
    const intent =
      intentParam === null
        ? "signin"
        : isAuthIntent(intentParam)
          ? intentParam
          : null;

    if (intent === null) return badRequest();

    const accessParam = url.searchParams.get("access");
    const access =
      accessParam === null
        ? "read"
        : isAccessLevel(accessParam)
          ? accessParam
          : null;

    if (access === null) return badRequest();

    // Bounce before touching a flag or a state: a preview or legacy host must
    // run the whole flow on the origin whose redirect URI is registered.
    const origin = originFor(request, context.publicOrigin);
    const requestOrigin = new URL(request.url).origin;

    if (origin !== requestOrigin && !url.searchParams.has(resumedParam)) {
      return redirect(canonicalUrl(request, origin));
    }

    const service = yield* serviceFor(serviceId);

    // A disabled or unlanded service is indistinguishable from one that does
    // not exist (ARCHITECTURE §9).
    if (service === null) return notFound();

    // Every start writes a state row, so this is checked before the row and
    // before the provider redirect. A missing header (a local run) shares one
    // key: limiting the developer is harmless.
    const clientIp = request.headers.get("CF-Connecting-IP") ?? "local";
    const decision = context.rateLimit.check(clientIp);

    if (!decision.allowed) return tooManyRequests(decision.retryAfterMs);

    if (intent !== "signin" && sessionAccountId === null) {
      return redirect(signinErrorLocation("signin_required"));
    }

    const returnTo = sanitizeReturnTo(url.searchParams.get("return"));
    const tz = normalizeTimezone(url.searchParams.get("tz"));

    // PKCE protects the code exchange on every provider that supports it; the
    // verifier stays in the state row and only the S256 challenge travels.
    const codeVerifier = service.auth.supportsPkce ? randomToken(32) : null;
    const codeChallenge =
      codeVerifier === null
        ? undefined
        : yield* digest(
            sha256Base64Url(codeVerifier),
            "Could not prepare the sign-in request.",
          );

    // Write scopes are requested only by an explicit upgrade, never by sign-in
    // (PLAN.md: permissions are incremental).
    const wantsWrite = intent === "scopes" && access === "write";
    const scopes = wantsWrite
      ? [
          ...new Set([
            ...service.auth.scopes.read,
            ...service.auth.scopes.write,
          ]),
        ]
      : service.auth.scopes.read;

    // The state lives in D1, never in a cookie. The old stats handshake signed
    // it for the same reason: iOS Safari dropped the cookie before the
    // callback, so a handshake that needs browser storage fails for real users
    // on ITP. A single-use row needs none.
    const states = yield* OAuthStates;
    const at = context.now();
    const state = randomToken(32);

    // The nonce is the row's only proof that the browser redeeming the state
    // is the one that started the flow; only its hash is stored, so a database
    // reader cannot replay the cookie.
    const nonce = randomToken(32);

    yield* states.create(
      {
        id: state,
        service: serviceId,
        intent,
        accountId: intent === "signin" ? null : sessionAccountId,
        codeVerifier,
        nonceHash: yield* digest(
          sha256Hex(nonce),
          "Could not prepare the sign-in request.",
        ),
        tz,
        requestedScopes: scopes.join(" "),
        returnTo,
        expiresAt: at + stateLifetimeMs,
      },
      at,
    );

    const redirectUri = `${origin}${callbackPath(serviceId)}`;
    const response = redirect(
      service.auth.authorizeUrl({
        state,
        redirectUri,
        scopes,
        codeChallenge,
        // New permissions only appear when the provider shows its dialog
        // again; sign-in and linking already show it.
        forceConsent: intent === "scopes",
      }),
    );

    response.headers.append(
      "set-cookie",
      oauthCookie(serviceId, state, nonce, cookieSecure(request)),
    );

    return response;
  });

/** The merge page that redeems the offer (T22, T28). */
const mergeRedirect = (
  context: AuthContext,
  survivorAccountId: string,
  mergedAccountId: string,
  now: number,
): Effect.Effect<Response, UpstreamError> =>
  createMergeOffer(
    context.tokenKey,
    { survivorAccountId, mergedAccountId },
    now,
  ).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`Could not sign the merge offer: ${error.message}`),
    ),
    Effect.mapError(
      () =>
        new UpstreamError({
          service: "crypto",
          message: "Could not prepare the merge link.",
          status: null,
        }),
    ),
    Effect.map((offer) =>
      redirect(
        `/settings/connections/merge?offer=${encodeURIComponent(offer)}`,
      ),
    ),
  );

/** `GET /api/auth/:service/callback`; Apple's POST is replayed as a GET. */
const callback = (
  context: AuthContext,
  request: Request,
  serviceId: ServiceId,
  sessionAccountId: string | null,
): Effect.Effect<
  Response,
  AuthFailure,
  MusicServices | OAuthStates | Identities | Accounts | Profiles | Session
> =>
  Effect.gen(function* () {
    const service = yield* serviceFor(serviceId);

    if (service === null) return notFound();

    const params = readParams(request);
    const states = yield* OAuthStates;
    const at = context.now();

    const stateValue = params.get("state");

    if (stateValue === null || stateValue.length === 0) {
      return redirect(signinErrorLocation("state_mismatch"));
    }

    const state = yield* states.consume(stateValue, at);

    // A replayed or expired callback finds no row: consuming deleted it.
    if (state === null) return redirect(signinErrorLocation("expired"));

    if (state.service !== serviceId) {
      return redirect(signinErrorLocation("state_mismatch"));
    }

    // The state value travels through the provider and can be copied out of
    // the authorize URL, so it proves nothing about the browser that redeems
    // it. The browser must also still hold the nonce issued with this row, or
    // a link started by one user could attach a victim's identity to it.
    const nonce = oauthNonce(request, stateValue);
    const nonceHash =
      nonce === null
        ? null
        : yield* digest(
            sha256Hex(nonce),
            "Could not prepare the sign-in request.",
          );

    if (
      state.nonceHash === null ||
      nonceHash === null ||
      !constantTimeEqual(nonceHash, state.nonceHash)
    ) {
      return redirect(signinErrorLocation("state_mismatch"));
    }

    const providerError = params.get("error");

    if (providerError !== null) {
      // The state was consumed above, so a failed handshake is single use too.
      return redirect(signinErrorLocation(providerErrorReason(providerError)));
    }

    // A link or scope upgrade acts on the account that started the flow, so
    // the browser must still be signed in as that account; a lost or swapped
    // cookie must not let the callback act on a different one. Sign-in is
    // exempt: its identity decides which account, by design.
    if (state.intent !== "signin") {
      if (sessionAccountId === null) {
        return redirect(signinErrorLocation("signin_required"));
      }

      if (sessionAccountId !== state.accountId) {
        return redirect(signinErrorLocation("account_mismatch"));
      }
    }

    // Last.fm's web auth calls the exchanged value `token`; every other
    // provider calls it `code`. One name for the provider's authorisation is
    // all the rest of this handler needs.
    const code = params.get("code") ?? params.get("token");

    if (code === null || code.length === 0) {
      return redirect(signinErrorLocation("missing_code"));
    }

    const redirectUri = `${originFor(request, context.publicOrigin)}${callbackPath(serviceId)}`;
    const tokens = yield* service.auth.exchangeCode({
      code,
      redirectUri,
      codeVerifier: state.codeVerifier ?? undefined,
    });
    const identity = yield* service.auth.identity(tokens.accessToken);

    const identities = yield* Identities;
    const existing = yield* identities.byExternal(
      serviceId,
      identity.externalUserId,
    );
    const outcome = decideAuthOutcome({
      intent: state.intent,
      sessionAccountId,
      existingAccountId: existing?.accountId ?? null,
    });

    const sealed: SealedTokens = {
      accessTokenEnc: yield* seal(context.tokenKey, tokens.accessToken),
      refreshTokenEnc:
        tokens.refreshToken === null
          ? null
          : yield* seal(context.tokenKey, tokens.refreshToken),
      accessExpiresAt:
        tokens.expiresInMs === null ? null : at + tokens.expiresInMs,
      // A provider that reports no scopes gets the ones this flow asked for:
      // keeping the old set would send the UI through the write-scope upgrade
      // again for permissions the user just granted.
      scopes:
        tokens.scopes.length > 0
          ? tokens.scopes.join(" ")
          : state.requestedScopes.trim() || null,
    };

    switch (outcome.kind) {
      case "signin-existing": {
        if (existing === null) return redirect(signinErrorLocation("internal"));

        // A soft-deleted account keeps its rows for the sweep, but a session
        // for it would never resolve. The deletion flow removes the identity,
        // so this only guards a delete that raced the callback.
        const accounts = yield* Accounts;

        if ((yield* accounts.byId(outcome.accountId)) === null) {
          return redirect(signinErrorLocation("internal"));
        }

        yield* refreshConnectedIdentity(
          identities,
          existing,
          sealed,
          identity,
          at,
        );

        // An account that signed up through a provider without an email, or
        // before the address was required, gets one from this sign-in.
        const profiles = yield* Profiles;

        yield* defaultContactEmail(
          profiles,
          outcome.accountId,
          mergedProfile(existing, identity),
          at,
        );

        const session = yield* Session;
        const created = yield* session.create(
          outcome.accountId,
          request.headers.get("user-agent"),
        );

        return redirectWithSession(
          state.returnTo,
          created.token,
          cookieSecure(request),
        );
      }

      case "create-account": {
        const accounts = yield* Accounts;
        const profiles = yield* Profiles;
        const account = yield* accounts.create(
          {
            displayName: displayNameFor(identity),
            avatarUrl: identity.avatarUrl,
            timezone: normalizeTimezone(state.tz),
          },
          at,
        );

        yield* profiles.ensure(account.id, at);

        // A brand-new profile publishes the picture its sign-in provider
        // supplied. Later sign-ins and links deliberately do not touch this:
        // once the owner has a profile, only Settings changes the avatar.
        if (identity.avatarUrl !== null) {
          yield* profiles.setAvatarService(account.id, serviceId, at);
        }

        yield* defaultContactEmail(profiles, account.id, identity, at);

        const linked = yield* identities.link(
          newIdentity(account.id, serviceId, identity, sealed),
          at,
        );

        // Another callback may have created this identity between the read
        // above and the insert. Its account wins, and the empty account this
        // request made is removed rather than left behind.
        if (!linked.created && linked.identity.accountId !== account.id) {
          // Best effort: the account has no identity and no session, so a
          // failed cleanup leaves nothing a user can see or sign into.
          yield* accounts.remove(account.id).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                console.warn(
                  `Failed to remove the orphaned account ${account.id} after a lost sign-in race`,
                  cause,
                );
              }),
            ),
          );

          yield* defaultContactEmail(
            profiles,
            linked.identity.accountId,
            identity,
            at,
          );

          const session = yield* Session;
          const created = yield* session.create(
            linked.identity.accountId,
            request.headers.get("user-agent"),
          );

          return redirectWithSession(
            state.returnTo,
            created.token,
            cookieSecure(request),
          );
        }

        const session = yield* Session;
        const created = yield* session.create(
          account.id,
          request.headers.get("user-agent"),
        );

        return redirectWithSession(
          state.returnTo,
          created.token,
          cookieSecure(request),
        );
      }

      case "link": {
        const profiles = yield* Profiles;

        if (existing === null) {
          const linked = yield* identities.link(
            newIdentity(outcome.accountId, serviceId, identity, sealed),
            at,
          );

          if (!linked.created && linked.identity.accountId !== outcome.accountId) {
            return yield* mergeRedirect(
              context,
              outcome.accountId,
              linked.identity.accountId,
              at,
            );
          }

          // A later link can supply the address an earlier provider omitted.
          yield* defaultContactEmail(profiles, outcome.accountId, identity, at);

          return redirect(state.returnTo);
        }

        if (existing.accountId !== outcome.accountId) {
          return yield* mergeRedirect(
            context,
            outcome.accountId,
            existing.accountId,
            at,
          );
        }

        yield* refreshConnectedIdentity(
          identities,
          existing,
          sealed,
          identity,
          at,
        );

        yield* defaultContactEmail(
          profiles,
          outcome.accountId,
          mergedProfile(existing, identity),
          at,
        );

        return redirect(state.returnTo);
      }

      case "merge":
        return yield* mergeRedirect(
          context,
          outcome.survivorAccountId,
          outcome.mergedAccountId,
          at,
        );

      case "scopes": {
        if (existing === null) {
          return redirect(signinErrorLocation("not_connected"));
        }

        yield* refreshConnectedIdentity(
          identities,
          existing,
          sealed,
          identity,
          at,
        );

        return redirect(state.returnTo);
      }

      case "signin-required":
        return redirect(signinErrorLocation("signin_required"));

      case "not-connected":
        return redirect(signinErrorLocation("not_connected"));

      case "account-mismatch":
        return redirect(signinErrorLocation("account_mismatch"));
    }
  });

/**
 * Dispatches one auth request.
 *
 * The registry is built per request with the account's targeting key, so a
 * service enabled only for one account can still be linked by that account.
 */
const handle = (
  context: AuthContext,
  request: Request,
): Effect.Effect<
  Response,
  AuthFailure,
  Session | Accounts | Identities | Profiles | OAuthStates
> =>
  Effect.gen(function* () {
    const url = new URL(request.url, "http://localhost");
    const route = parseAuthPath(url.pathname);

    if (route === null) return notFound();

    if (route.action === "start" && request.method !== "GET") {
      return methodNotAllowed("GET");
    }

    if (
      route.action === "callback" &&
      request.method !== "GET" &&
      request.method !== "POST"
    ) {
      return methodNotAllowed("GET, POST");
    }

    // Apple posts a cross-site form, which never carries the Lax nonce
    // cookie. Replaying it as a same-origin GET means the callback itself
    // always sees the cookie that proves the browser started the flow.
    if (route.action === "callback" && request.method === "POST") {
      return yield* Effect.promise(() => replayFormPost(request));
    }

    const session = yield* Session;
    const resolved = yield* session.resolve(request);
    const targetingKey = resolved?.account.id ?? "anonymous";

    const response =
      route.action === "start"
        ? start(
            context,
            request,
            url,
            route.service,
            resolved?.account.id ?? null,
          )
        : callback(
            context,
            request,
            route.service,
            resolved?.account.id ?? null,
          ).pipe(
            Effect.map((callbackResponse) => {
              // The nonce is single use with its state, whatever the outcome.
              callbackResponse.headers.append(
                "set-cookie",
                clearOAuthCookie(
                  route.service,
                  readParams(request).get("state"),
                  cookieSecure(request),
                ),
              );
              callbackResponse.headers.append(
                "set-cookie",
                clearLegacyOAuthCookie(route.service, cookieSecure(request)),
              );

              return callbackResponse;
            }),
          );

    return yield* response.pipe(
      Effect.provide(
        MusicServices.layer(context.services).pipe(
          Layer.provide(Flags.layer(context.flags, targetingKey)),
        ),
      ),
    );
  });

/**
 * Builds the fetch-shaped handler the middleware calls.
 *
 * Every typed failure becomes a `/signin?error=` redirect, and a defect is
 * logged and reported the same way: a sign-in must never answer with a stack
 * trace, and the user always has a page to retry from.
 */
export const createAuthHandler = (options: AuthRoutesOptions) => {
  const now = options.now ?? (() => Date.now());
  const context: AuthContext = {
    tokenKey: options.tokenKey,
    publicOrigin: new URL(options.publicOrigin).origin,
    services: options.services,
    flags: options.flags,
    now,
    rateLimit: options.rateLimit ?? startLimiter,
  };

  const database = DatabaseLive(options.db);
  const repositories = Layer.mergeAll(
    Accounts.layer,
    Identities.layer,
    Profiles.layer,
    OAuthStates.layer,
    Sessions.layer,
  ).pipe(Layer.provide(database));
  const live = Session.layerWithClock(now).pipe(
    Layer.provideMerge(repositories),
  );

  return (request: Request): Promise<Response> =>
    Effect.runPromise(
      handle(context, request).pipe(
        Effect.provide(live),
        // Effect has no generic `catchAll`; an empty tag table uses the
        // fallback for every typed failure, which still keeps `failure` typed.
        Effect.catchTags({}, (failure: AuthFailure) =>
          Effect.sync(() => {
            console.error("OAuth route failed", failure);

            return redirect(signinErrorLocation(failureReason(failure)));
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error("OAuth route crashed", cause);

            return redirect(signinErrorLocation("internal"));
          }),
        ),
      ),
    );
};
