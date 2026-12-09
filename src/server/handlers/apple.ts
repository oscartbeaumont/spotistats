import type { ConfigError } from "effect/Config";
import { Effect, Layer, Schema } from "effect";
import { HttpApiError } from "effect/http-api";

import { AppleMusicToken, type UpstreamError } from "~/api";

import {
  encryptToken,
  type CryptoKeyInvalid,
} from "../crypto";
import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Sessions } from "../db/sessions";
import { Flags, type FlagsSource } from "../flags";
import { Session } from "../session";
import {
  verifyMusicUserToken,
  type AppleBindings,
} from "../services/apple";
import {
  appleDeveloperToken,
  type AppleDeveloperTokenError,
} from "../services/apple/developerToken";

/**
 * The Apple Music bridge (T15, ARCHITECTURE §5).
 *
 * Sign in with Apple is a generic OAuth route (T11). What is Apple-specific is
 * the second half: MusicKit JS needs a developer token before it can ask the
 * person to authorise, and the Music User Token it returns has to be attached
 * to the identity that the Sign in with Apple callback just created.
 *
 * These are raw `Request`/`Response` handlers beside the OAuth routes rather
 * than endpoints on the shared `HttpApi`: they carry a browser flow, answer
 * with their own cache headers, and must 404 (not report a validation error)
 * when `service-apple-music` is off. Both routes are signed-in only; the SIWA
 * callback creates the session before MusicKit runs, which is what "mid
 * sign-in" means here.
 *
 * The Music User Token is stored in `refresh_token_enc` (ARCHITECTURE §3) and
 * mirrored into the access-token column, which is what every service call
 * reads. It has no refresh grant; Apple answers 401 or 403 when it stops
 * working, which T13 turns into `reauth_required`.
 */

export const appleDeveloperTokenPath = "/api/apple/developer-token";

export const appleMusicTokenPath =
  "/api/connections/apple-music/music-token";

const noStore = { "cache-control": "no-store" } as const;

/**
 * The developer token is the application's credential, not the person's, and
 * it stays valid for months. Five minutes keeps a reconnect from refetching it
 * while still bounding how long a browser can reuse it.
 */
const shortCache = { "cache-control": "private, max-age=300" } as const;

const json = (
  status: number,
  body: unknown,
  cache: { readonly "cache-control": string } = noStore,
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "cache-control": cache["cache-control"],
      "content-type": "application/json; charset=utf-8",
    },
  });

const notFound = (): Response => new Response("Not Found", { status: 404, headers: noStore });

const badRequest = (message: string): Response => json(400, { error: message });

const serviceUnavailable = (message: string): Response =>
  json(503, { error: message });

const methodNotAllowed = (allow: string): Response =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { ...noStore, allow },
  });

export interface AppleRoutesOptions {
  readonly db: D1Database;
  readonly flags: FlagsSource;
  /** `TOKEN_ENCRYPTION_KEY`, for sealing the Music User Token. */
  readonly tokenKey: string;
  /** The Apple credentials and the limiter the service calls use. */
  readonly bindings: AppleBindings;
  /** Injected in tests so developer-token caching is deterministic. */
  readonly now?: () => number;
}

interface AppleRequestContext {
  readonly tokenKey: string;
  readonly bindings: AppleBindings;
  readonly flags: FlagsSource;
  readonly now: () => number;
}

/** Apple's flag, evaluated for this request's account. */
const appleEnabled = (
  source: FlagsSource,
  accountId: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const flags = yield* Flags;

    return yield* flags.isEnabled("service-apple-music");
  }).pipe(Effect.provide(Flags.layer(source, accountId)));

const readMusicToken = (
  request: Request,
): Effect.Effect<AppleMusicToken, HttpApiError.BadRequest> =>
  Effect.gen(function* () {
    // A body that is not JSON and a body that is the wrong shape are the same
    // answer: the caller did not send a Music User Token.
    const body = yield* Effect.tryPromise({
      try: () => request.json<unknown>(),
      catch: () => new HttpApiError.BadRequest({}),
    });

    return yield* Schema.decodeUnknownEffect(AppleMusicToken)(body).pipe(
      Effect.mapError(() => new HttpApiError.BadRequest({})),
    );
  });

/** `GET /api/apple/developer-token`. */
const developerToken = (
  context: AppleRequestContext,
  request: Request,
): Effect.Effect<
  Response,
  HttpApiError.Unauthorized | HttpApiError.NotFound | AppleDeveloperTokenError | UpstreamError,
  Session
> =>
  Effect.gen(function* () {
    const session = yield* Session;
    const resolved = yield* session.resolve(request);

    // The flag is checked before the session so a disabled service answers
    // 404 even to a caller with no cookie; a 401 would confirm the route
    // exists (T15's acceptance criteria).
    if (
      !(yield* appleEnabled(context.flags, resolved?.account.id ?? "anonymous"))
    ) {
      return notFound();
    }

    if (resolved === null) return yield* new HttpApiError.Unauthorized({});

    const issued = yield* appleDeveloperToken(
      {
        teamId: context.bindings.APPLE_TEAM_ID,
        keyId: context.bindings.APPLE_KEY_ID,
        privateKey: context.bindings.APPLE_PRIVATE_KEY,
      },
      context.now,
    );

    return json(
      200,
      {
        token: issued.token,
        expiresAt: issued.expiresAtMs,
      },
      shortCache,
    );
  });

/** `POST /api/connections/apple-music/music-token`. */
const musicToken = (
  context: AppleRequestContext,
  request: Request,
): Effect.Effect<
  Response,
  | HttpApiError.Unauthorized
  | HttpApiError.NotFound
  | HttpApiError.BadRequest
  | CryptoKeyInvalid
  | UpstreamError,
  Session | Identities
> =>
  Effect.gen(function* () {
    const session = yield* Session;
    const resolved = yield* session.resolve(request);

    // As with the developer token, the flag wins over authentication so a
    // disabled service cannot be discovered through a 401.
    if (
      !(yield* appleEnabled(context.flags, resolved?.account.id ?? "anonymous"))
    ) {
      return notFound();
    }

    if (resolved === null) return yield* new HttpApiError.Unauthorized({});

    const account = resolved.account;
    const payload = yield* readMusicToken(request);
    const identities = yield* Identities;
    const connections = yield* identities.listByAccount(account.id);
    // A person can have more than one Apple identity row only after a merge
    // or a hand edit; MusicKit authorises the most recent one.
    const apple = connections
      .filter((identity) => identity.service === "apple-music")
      .at(-1);

    if (apple === undefined) return notFound();

    const verified = yield* verifyMusicUserToken(
      context.bindings,
      payload.musicUserToken,
      { now: context.now },
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );

    if (!verified.ok) {
      return verified.error._tag === "ServiceUnauthorized"
        ? badRequest("Apple rejected that Music User Token. Try connecting again.")
        : serviceUnavailable("Apple Music is unavailable right now. Try again later.");
    }

    const sealed = yield* encryptToken(
      context.tokenKey,
      payload.musicUserToken,
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, message: error.message }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );

    if (!sealed.ok) {
      return serviceUnavailable("The Apple Music token could not be stored.");
    }

    const at = context.now();
    const updated = yield* identities.updateTokens(
      apple.id,
      {
        // A Music User Token has no refresh grant; a null access expiry stops
        // the token store from trying to refresh it.
        accessTokenEnc: sealed.value,
        accessExpiresAt: null,
        refreshTokenEnc: sealed.value,
      },
      at,
    );

    if (!updated) return notFound();

    if (apple.status !== "active") {
      yield* identities.setStatus(apple.id, "active", null, at);
    }

    return json(200, {
      connected: true,
      storefront: verified.value.storefront,
    });
  });

type AppleRouteFailure =
  | HttpApiError.Unauthorized
  | HttpApiError.NotFound
  | HttpApiError.BadRequest
  | CryptoKeyInvalid
  | AppleDeveloperTokenError
  | UpstreamError
  | ConfigError;

const failureResponse = (failure: AppleRouteFailure): Response => {
  switch (failure._tag) {
    case "Unauthorized":
      return json(401, { error: "Sign in to connect Apple Music." });
    case "NotFound":
      return notFound();
    case "BadRequest":
      return badRequest("The request body is not a Music User Token.");
    case "UpstreamError":
      return json(502, { error: "Spotistats could not save the connection." });
    case "AppleKeyInvalid":
    case "AppleSigningFailed":
    case "CryptoKeyInvalid":
      return serviceUnavailable("Apple Music is not configured on this server.");
    case "ConfigError":
      return json(500, { error: "Spotistats is misconfigured." });
  }
};

const handle = (
  context: AppleRequestContext,
  request: Request,
): Effect.Effect<Response, AppleRouteFailure, Session | Identities> =>
  Effect.gen(function* () {
    const pathname = new URL(request.url, "http://localhost").pathname;

    if (pathname === appleDeveloperTokenPath) {
      if (request.method !== "GET") return methodNotAllowed("GET");

      return yield* developerToken(context, request);
    }

    if (pathname === appleMusicTokenPath) {
      if (request.method !== "POST") return methodNotAllowed("POST");

      return yield* musicToken(context, request);
    }

    return notFound();
  });

/**
 * Builds the fetch-shaped handler the middleware calls.
 *
 * The session stack is the same one the JSON API uses, so these routes cannot
 * resolve an account differently. A typed failure becomes a JSON answer with a
 * status the browser can act on, and a defect is logged and reported as a 500:
 * a connection screen must always have something to show.
 */
export const createAppleHandler = (options: AppleRoutesOptions) => {
  const now = options.now ?? (() => Date.now());
  const context: AppleRequestContext = {
    tokenKey: options.tokenKey,
    bindings: options.bindings,
    flags: options.flags,
    now,
  };

  const database = DatabaseLive(options.db);
  const repositories = Layer.mergeAll(
    Accounts.layer,
    Identities.layer,
    Sessions.layer,
  ).pipe(Layer.provide(database));
  const live = Session.layerWithClock(now).pipe(
    Layer.provideMerge(repositories),
  );

  return (request: Request): Promise<Response> =>
    Effect.runPromise(
      handle(context, request).pipe(
        Effect.provide(live),
        Effect.catchTags({}, (failure: AppleRouteFailure) =>
          Effect.sync(() => failureResponse(failure)),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error("Apple Music route crashed", cause);

            return json(500, { error: "Something went wrong. Try again." });
          }),
        ),
      ),
    );
};
