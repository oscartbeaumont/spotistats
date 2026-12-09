import { Context, Effect, Layer } from "effect";

import type { UpstreamError } from "~/api";

import { decryptToken, encryptToken } from "../crypto";
import { Identities, type Identity } from "../db/identities";
import { CloudflareEnv } from "../env";
import {
  ServiceNotSupported,
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "./errors";
import { isServiceId } from "./model";
import type { OAuthTokens } from "./MusicService";
import { MusicServices } from "./registry";

/**
 * Access tokens for service calls (ARCHITECTURE §10).
 *
 * Stored tokens are sealed; this service is the one place that opens them and
 * the one place that refreshes them. A token expiring within a minute is
 * refreshed before it is returned, so a sync page never has to handle a 401
 * that was predictable. A refresh the provider rejects marks the connection
 * `reauth_required` and fails, which is what tells Settings to ask the user to
 * sign in again.
 *
 * Refresh is not serialised across requests. Providers that rotate refresh
 * tokens (Spotify PKCE, SoundCloud) make the loser of a concurrent refresh
 * send a token that is no longer valid, so a rejection is checked against the
 * row again before it is treated as a real re-auth: another caller's fresh
 * token is adopted, and a rotated refresh token is retried once.
 */

/** How close to expiry a token counts as expiring. */
const refreshWindowMs = 60_000;

export interface IdentityAccessToken {
  readonly accessToken: string;
  /** When the token lapses, or `null` if the provider gave no expiry. */
  readonly expiresAtMs: number | null;
}

export interface IdentityTokensService {
  readonly get: (
    identity: Identity,
  ) => Effect.Effect<IdentityAccessToken, ServiceError>;
}

export interface IdentityTokensOptions {
  /** Injected in tests so expiry and refresh windows are deterministic. */
  readonly now?: () => number;
}

const databaseFailure = (
  service: string,
  message: string,
  error: UpstreamError,
): ServiceUpstreamError =>
  new ServiceUpstreamError({
    service,
    status: null,
    message: `${message}: ${error.message}`,
  });

const make = (
  options: IdentityTokensOptions = {},
): Effect.Effect<
  IdentityTokensService,
  never,
  CloudflareEnv | Identities | MusicServices
> =>
  Effect.gen(function* () {
    const env = yield* CloudflareEnv;
    const identities = yield* Identities;
    const music = yield* MusicServices;
    const now = options.now ?? Date.now;

    /** Marks a connection as needing a new sign-in, then fails. */
    const markReauth = (
      identity: Identity,
      message: string,
    ): Effect.Effect<never, ServiceUnauthorized | ServiceUpstreamError> =>
      Effect.gen(function* () {
        yield* identities
          .setStatus(identity.id, "reauth_required", message, now())
          .pipe(
            Effect.mapError((error) =>
              databaseFailure(identity.service, "Failed to mark the connection", error),
            ),
          );

        return yield* new ServiceUnauthorized({
          service: identity.service,
          message,
        });
      });

    /**
     * Opens one sealed token. A bad key is the server's problem and must not
     * mark every account for re-authorisation; a token that will not open is
     * unusable, so that connection is the one asked to sign in again.
     */
    const open = (
      identity: Identity,
      sealed: string,
      name: string,
    ): Effect.Effect<string, ServiceUnauthorized | ServiceUpstreamError> =>
      decryptToken(env.TOKEN_ENCRYPTION_KEY, sealed).pipe(
        Effect.catchTags({
          CryptoKeyInvalid: (error) =>
            Effect.fail(
              new ServiceUpstreamError({
                service: identity.service,
                status: null,
                message: `TOKEN_ENCRYPTION_KEY is invalid: ${error.message}`,
              }),
            ),
          CryptoUnsupportedVersion: () =>
            markReauth(
              identity,
              `The stored ${name} uses an unknown encryption scheme.`,
            ),
          CryptoDecryptFailed: () =>
            markReauth(identity, `The stored ${name} could not be decrypted.`),
        }),
      );

    const seal = (
      identity: Identity,
      plaintext: string,
      name: string,
    ): Effect.Effect<string, ServiceUpstreamError> =>
      encryptToken(env.TOKEN_ENCRYPTION_KEY, plaintext).pipe(
        Effect.mapError(
          (error) =>
            new ServiceUpstreamError({
              service: identity.service,
              status: null,
              message: `Failed to seal the ${name}: ${error.message}`,
            }),
        ),
      );

    const reload = (
      identity: Identity,
    ): Effect.Effect<Identity | null, ServiceUpstreamError> =>
      identities.byId(identity.id).pipe(
        Effect.mapError((error) =>
          databaseFailure(
            identity.service,
            "Failed to re-read the connection",
            error,
          ),
        ),
      );

    /** The row as it is now, or the copy this call started with. */
    const latest = (fallback: Identity) =>
      Effect.gen(function* () {
        const current = yield* reload(fallback);

        return current ?? fallback;
      });

    /** Seals a successful refresh and makes it the row's current tokens. */
    const store = (
      row: Identity,
      tokens: OAuthTokens,
    ): Effect.Effect<IdentityAccessToken, ServiceUnauthorized | ServiceUpstreamError> =>
      Effect.gen(function* () {
        const issuedAt = now();
        const accessTokenEnc = yield* seal(
          row,
          tokens.accessToken,
          "access token",
        );
        const refreshTokenEnc =
          tokens.refreshToken === null
            ? undefined
            : yield* seal(row, tokens.refreshToken, "refresh token");
        const expiresAtMs =
          tokens.expiresInMs === null ? null : issuedAt + tokens.expiresInMs;

        const stored = yield* identities
          .updateTokens(
            row.id,
            { accessTokenEnc, accessExpiresAt: expiresAtMs, refreshTokenEnc },
            issuedAt,
          )
          .pipe(
            Effect.mapError((error) =>
              databaseFailure(
                row.service,
                "Failed to store the refreshed token",
                error,
              ),
            ),
          );

        if (!stored) {
          return yield* new ServiceUnauthorized({
            service: row.service,
            message: "The connection no longer exists.",
          });
        }

        return { accessToken: tokens.accessToken, expiresAtMs };
      });

    const get: IdentityTokensService["get"] = (identity) =>
      Effect.gen(function* () {
        // A connection with only a refresh token (every account migrated from
        // the pre-rebuild app, which never stored access tokens) is treated
        // as expired and refreshed; only a missing refresh token as well
        // needs a new sign-in.
        const startedWith = identity.accessTokenEnc;
        const expiring =
          startedWith === null ||
          (identity.accessExpiresAt !== null &&
            identity.accessExpiresAt - now() <= refreshWindowMs);

        if (!expiring) {
          const accessToken = yield* open(identity, startedWith, "access token");

          return { accessToken, expiresAtMs: identity.accessExpiresAt };
        }

        /**
         * A token another caller stored while this one was deciding what to
         * do. It is only usable when it is both different and outside the
         * refresh window; a very short-lived token still needs refreshing.
         */
        const newerAccessToken = (row: Identity) =>
          Effect.gen(function* () {
            if (row.accessTokenEnc === null) return null;
            if (row.accessTokenEnc === startedWith) return null;

            const fresh =
              row.accessExpiresAt === null ||
              row.accessExpiresAt - now() > refreshWindowMs;

            if (!fresh) return null;

            const accessToken = yield* open(
              row,
              row.accessTokenEnc,
              "access token",
            );

            return {
              accessToken,
              expiresAtMs: row.accessExpiresAt,
            } satisfies IdentityAccessToken;
          });

        let row = yield* latest(identity);
        const adopted = yield* newerAccessToken(row);

        if (adopted !== null) return adopted;

        const firstRefreshEnc = row.refreshTokenEnc;

        if (firstRefreshEnc === null) {
          return yield* markReauth(
            row,
            row.accessTokenEnc === null
              ? "No access token is stored for this connection."
              : "The access token expired and there is no refresh token.",
          );
        }

        if (!isServiceId(row.service)) {
          return yield* new ServiceNotSupported({
            service: row.service,
            capability: "token refresh",
          });
        }

        const service = yield* music.get(row.service);

        /** A refresh whose rejection is data, so the row can be checked. */
        const attempt = (attemptRow: Identity, refreshToken: string) =>
          service.auth
            .refresh({
              refreshToken,
              externalUserId: attemptRow.externalUserId,
            })
            .pipe(
              Effect.map((tokens) => ({ kind: "tokens" as const, tokens })),
              Effect.catchTag("ServiceUnauthorized", (error) =>
                Effect.succeed({
                  kind: "rejected" as const,
                  message: error.message,
                }),
              ),
            );

        let refreshTokenEnc: string = firstRefreshEnc;
        let refreshToken = yield* open(row, refreshTokenEnc, "refresh token");
        let outcome = yield* attempt(row, refreshToken);

        if (outcome.kind === "tokens") {
          return yield* store(row, outcome.tokens);
        }

        // Rejected. Another request may have refreshed while this one was in
        // flight: adopt its freshly stored token instead of forcing a sign-in.
        row = yield* latest(row);
        const afterRejection = yield* newerAccessToken(row);

        if (afterRejection !== null) return afterRejection;

        // The access token is still the old one, but the refresh token was
        // rotated by a concurrent winner. Retry once with the stored one.
        if (
          row.refreshTokenEnc !== null &&
          row.refreshTokenEnc !== refreshTokenEnc
        ) {
          refreshTokenEnc = row.refreshTokenEnc;
          refreshToken = yield* open(row, refreshTokenEnc, "refresh token");
          outcome = yield* attempt(row, refreshToken);

          if (outcome.kind === "tokens") {
            return yield* store(row, outcome.tokens);
          }
        }

        const finalRow = yield* latest(row);
        const finalToken = yield* newerAccessToken(finalRow);

        if (finalToken !== null) return finalToken;

        // Only mark the connection when the row still holds the token the
        // provider actually rejected; otherwise a healthy row was overwritten.
        if (finalRow.refreshTokenEnc === refreshTokenEnc) {
          return yield* markReauth(finalRow, outcome.message);
        }

        return yield* new ServiceUnauthorized({
          service: finalRow.service,
          message: `${outcome.message} (the connection changed during refresh)`,
        });
      });

    return { get } satisfies IdentityTokensService;
  });

export class IdentityTokens extends Context.Service<
  IdentityTokens,
  IdentityTokensService
>()("spotistats/IdentityTokens") {
  static readonly make = make;

  static readonly layer = (
    options?: IdentityTokensOptions,
  ): Layer.Layer<IdentityTokens, never, CloudflareEnv | Identities | MusicServices> =>
    Layer.effect(this, this.make(options));
}
