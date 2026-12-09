import { Effect } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import {
  Api,
  ServiceId,
  type SessionAccount,
  type SessionIdentity,
  type SessionResponse,
  type UpstreamError,
} from "~/api";
import type { RefreshResult } from "~/api";

import { Spotify, type SpotifyProfile } from "./spotify";
import { Tracking, type TrackingService } from "./tracking";
import type { Account } from "./db/accounts";
import { Identities, type Identity } from "./db/identities";
import { Flags, type FlagsSource } from "./flags";
import {
  Session,
  readSessionToken,
  sessionCookieName,
  sessionExpiryOptions,
} from "./session";
import type { SessionRequest } from "./session";
import { weekBounds } from "~/lib/weeks";

/**
 * Resolves the Spotify user behind a bearer token. A token Spotify rejects
 * becomes a declared 401, so the client can log the user out cleanly.
 */
const resolveUser = (authorization: string | undefined) =>
  Effect.gen(function* () {
    if (!authorization) return yield* new HttpApiError.Unauthorized({});
    const spotify = yield* Spotify;

    return yield* spotify.profile(authorization.replace(/^Bearer\s+/i, ""));
  }).pipe(
    Effect.catchTags({
      SpotifyUnauthorized: () => Effect.fail(new HttpApiError.Unauthorized({})),
      UpstreamError: (error) =>
        Effect.fail(
          error.status === 401 ? new HttpApiError.Unauthorized({}) : error,
        ),
    }),
  );

/** Runs a handler with the authenticated Spotify user in scope. */
const withUser = <A, E, R>(
  headers: { readonly authorization?: string | undefined },
  handler: (user: SpotifyProfile) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const user = yield* resolveUser(headers.authorization);

    return yield* handler(user);
  });

/** Runs a handler with the authenticated Spotify user and tracking service. */
const withTracking = <A, E, R>(
  headers: { readonly authorization?: string | undefined },
  handler: (
    tracking: TrackingService,
    user: SpotifyProfile,
  ) => Effect.Effect<A, E, R>,
) =>
  withUser(headers, (user) =>
    Effect.flatMap(Tracking, (tracking) => handler(tracking, user)),
  );

/** Weekly reads are available only while the listening sync is enabled. */
const withEnabledWeekly = <A, E, R>(
  headers: { readonly authorization?: string | undefined },
  handler: (
    tracking: TrackingService,
    user: SpotifyProfile,
  ) => Effect.Effect<A, E, R>,
) =>
  withTracking(headers, (tracking, user) =>
    Effect.gen(function* () {
      const access = yield* tracking.weeklyAccess(user.id);

      if (!access.enabled) return yield* new HttpApiError.Forbidden({});

      return yield* handler(tracking, user);
    }),
  );

/** The services in the contract, so a stored row with an unknown one is skipped. */
const serviceIds = new Set<string>(ServiceId.literals);

const isServiceId = (value: string): value is ServiceId => serviceIds.has(value);

const accountView = (account: Account): SessionAccount => ({
  id: account.id,
  displayName: account.displayName,
  avatarUrl: account.avatarUrl,
  timezone: account.timezone,
  createdAt: account.createdAt,
  updatedAt: account.updatedAt,
});

/**
 * Strips a connection down to what the browser may see.
 *
 * Token columns and the sync cursor never leave the Worker. A row naming a
 * service this build does not know (a rollback, a hand-inserted row) is
 * skipped rather than crashed on: the session stays usable and the connection
 * reappears when its service does.
 */
export const identityView = (identity: Identity): SessionIdentity | null => {
  if (!isServiceId(identity.service)) return null;

  return {
    id: identity.id,
    service: identity.service,
    externalUserId: identity.externalUserId,
    displayName: identity.displayName,
    email: identity.email,
    avatarUrl: identity.avatarUrl,
    scopes: identity.scopes,
    status: identity.status,
    historySync: identity.historySync,
    historyConsentedAt: identity.historyConsentedAt,
    lastSyncAt: identity.lastSyncAt,
    lastError: identity.lastError,
    createdAt: identity.createdAt,
  };
};

/** What a signed-in handler may use. */
export interface AccountContext {
  readonly account: Account;
  /** The hashed session id, for "sign out everywhere" and audit rows. */
  readonly sessionId: string;
}

/** The cookie attributes that remove `ss_session` from the browser. */
export const expireSessionCookie = HttpEffect.appendPreResponseHandler(
  (_request, response) =>
    Effect.orDie(
      HttpServerResponse.expireCookie(
        response,
        sessionCookieName,
        sessionExpiryOptions,
      ),
    ),
);

/**
 * Runs a handler with the signed-in account in scope (ARCHITECTURE §5).
 *
 * A missing, expired or deleted session is the declared 401 the client turns
 * into the signed-out state; every other failure keeps its own type so the
 * database's 502 is not mistaken for a sign-out.
 */
export const withAccount = <A, E, R>(
  request: SessionRequest,
  handler: (context: AccountContext) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const session = yield* Session;
    const resolved = yield* session.resolve(request);

    if (resolved === null) return yield* new HttpApiError.Unauthorized({});

    return yield* handler({
      account: resolved.account,
      sessionId: resolved.session.id,
    });
  });

/**
 * Who is signed in, what is connected and which flags are on.
 *
 * Shared by `GET /api/session` and the page render: the server needs the same
 * answer before it can choose between the landing page and the overview, and
 * both callers must see one account's view. Flags are evaluated for the
 * account's targeting key, so a service enabled for one account is reported on
 * that account's very next request.
 */
export const sessionView = (
  request: SessionRequest,
  source: FlagsSource,
): Effect.Effect<SessionResponse | null, UpstreamError, Session | Identities> =>
  Effect.gen(function* () {
    const session = yield* Session;
    const resolved = yield* session.resolve(request);

    if (resolved === null) return null;

    const identities = yield* Identities;
    const flags = yield* Effect.gen(function* () {
      const service = yield* Flags;

      return yield* service.snapshot();
    }).pipe(Effect.provide(Flags.layer(source, resolved.account.id)));

    const connections = yield* identities.listByAccount(resolved.account.id);

    return {
      account: accountView(resolved.account),
      identities: connections.flatMap((identity) => {
        const view = identityView(identity);

        return view === null ? [] : [view];
      }),
      flags,
    };
  });

/**
 * `GET /api/session` and `POST /api/session/logout`.
 *
 * Logout is idempotent: an expired or missing cookie is cleared too, because
 * otherwise the browser would keep sending it with every visit.
 */
export const SessionGroupLive = (source: FlagsSource) =>
  HttpApiBuilder.group(Api, "session", (handlers) =>
    handlers
      .handle("session", ({ request }) =>
        Effect.gen(function* () {
          const view = yield* sessionView(request, source);

          if (view === null) return yield* new HttpApiError.Unauthorized({});

          return view;
        }),
      )
      .handle("logout", ({ request }) =>
        Effect.gen(function* () {
          const session = yield* Session;
          const token = readSessionToken(request);

          if (token !== null) yield* session.destroy(token);

          yield* expireSessionCookie;
        }),
      ),
  );

export const AccountGroupLive = HttpApiBuilder.group(Api, "account", (handlers) =>
  handlers
    .handle("status", ({ headers }) =>
      withTracking(headers, (tracking, user) =>
        Effect.andThen(tracking.markRead(user.id), tracking.status(user.id)),
      ),
    )
    .handle("weeklyAccess", ({ headers }) =>
      withTracking(headers, (tracking, user) =>
        tracking.weeklyAccess(user.id),
      ),
    )
    .handle("weeklyHistory", ({ headers, query }) =>
      withEnabledWeekly(headers, (tracking, user) =>
        Effect.gen(function* () {
          const tzOffset = query.tzOffset ?? 0;

          const requestedPage = query.page ?? 1;
          const page = Number.isSafeInteger(requestedPage)
            ? Math.max(1, requestedPage)
            : 1;

          return yield* tracking.weeklyHistory(user.id, {
            tzOffset,
            page,
            limit: Math.max(1, Math.min(52, Math.floor(query.limit ?? 12))),
          });
        }),
      ),
    )
    .handle("weeklyInsights", ({ headers, params, query }) =>
      withEnabledWeekly(headers, (tracking, user) =>
        Effect.gen(function* () {
          const tzOffset = query.tzOffset ?? 0;
          const bounds = weekBounds(params.weekStart, tzOffset);

          if (
            bounds === null ||
            bounds.fromMs < 0 ||
            bounds.fromMs > Date.now()
          ) {
            return yield* new HttpApiError.BadRequest({});
          }

          return yield* tracking.weeklyInsights(user.id, bounds, tzOffset);
        }),
      ),
    )
    .handle("insights", ({ headers, query }) =>
      withTracking(headers, (tracking, user) =>
        tracking.insights(user.id, {
          tzOffset: query.tzOffset ?? 0,
          range: query.range ?? "all",
          fromMs: query.fromMs ?? null,
          toMs: query.toMs ?? null,
        }),
      ),
    )
    .handle("exportJson", ({ headers }) =>
      withTracking(headers, (tracking, user) => tracking.exportJson(user.id)),
    )
    .handle("exportCsv", ({ headers }) =>
      withTracking(headers, (tracking, user) => tracking.exportCsv(user.id)),
    )
    .handle("refresh", ({ headers }) =>
      withTracking(headers, (tracking, user) =>
        Effect.map(
          tracking.enqueueRefresh(user.id),
          (queued): RefreshResult => ({ queued }),
        ),
      ),
    )
    .handle("disable", ({ headers }) =>
      withTracking(headers, (tracking, user) =>
        Effect.andThen(tracking.disable(user.id), tracking.status(user.id)),
      ),
    )
    .handle("deleteData", ({ headers }) =>
      withTracking(headers, (tracking, user) =>
        Effect.andThen(tracking.deleteData(user.id), tracking.status(user.id)),
      ),
    ),
);
