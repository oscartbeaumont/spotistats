import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";

import { databaseError, firstRow } from "./error";

/**
 * Short-lived OAuth state rows (ARCHITECTURE §5).
 *
 * The state value is the primary key and is consumed exactly once: `consume`
 * deletes and returns in a single statement, so a replayed callback finds
 * nothing no matter how many tabs are open.
 */
export type OAuthIntent = "signin" | "link" | "scopes";

export interface OAuthState {
  /** The random state value; also the callback's lookup key. */
  readonly id: string;
  readonly service: string;
  readonly intent: OAuthIntent;
  /** Set for link and scope upgrades. */
  readonly accountId: string | null;
  /** PKCE verifier where the provider supports it. */
  readonly codeVerifier: string | null;
  /**
   * SHA-256 of the nonce in the browser's `ss_oauth` cookie. The state value
   * alone proves nothing about the browser, so the callback also has to hold
   * the nonce that was issued with this row (account-linking and login CSRF).
   */
  readonly nonceHash: string | null;
  /**
   * The browser's IANA timezone, captured at start so the account created by
   * the callback lands on the right day and hour boundaries (ARCHITECTURE §4).
   * Null when the browser did not send one.
   */
  readonly tz: string | null;
  readonly requestedScopes: string;
  /** A relative path, validated by T11 before it is stored. */
  readonly returnTo: string;
  readonly createdAt: number;
  /** Ten minutes. */
  readonly expiresAt: number;
}

export interface NewOAuthState {
  readonly id: string;
  readonly service: string;
  readonly intent: OAuthIntent;
  readonly accountId?: string | null;
  readonly codeVerifier?: string | null;
  readonly nonceHash?: string | null;
  readonly tz?: string | null;
  readonly requestedScopes: string;
  readonly returnTo: string;
  readonly expiresAt: number;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const create = (input: NewOAuthState, now: number) =>
    sql<OAuthState>`
      INSERT INTO oauth_states
        (id, service, intent, account_id, code_verifier, nonce_hash, tz, requested_scopes, return_to, created_at, expires_at)
      VALUES
        (${input.id}, ${input.service}, ${input.intent}, ${input.accountId ?? null},
         ${input.codeVerifier ?? null}, ${input.nonceHash ?? null}, ${input.tz ?? null},
         ${input.requestedScopes}, ${input.returnTo}, ${now}, ${input.expiresAt})
      RETURNING
        id,
        service,
        intent,
        account_id AS accountId,
        code_verifier AS codeVerifier,
        nonce_hash AS nonceHash,
        tz,
        requested_scopes AS requestedScopes,
        return_to AS returnTo,
        created_at AS createdAt,
        expires_at AS expiresAt
    `.pipe(
      Effect.mapError(databaseError("Failed to create the OAuth state")),
      Effect.flatMap(firstRow<OAuthState>("Failed to create the OAuth state")),
    );

  /**
   * Deletes and returns the state. Expired rows are deleted too, but reported
   * as absent so an old callback link cannot complete a sign-in.
   */
  const consume = (id: string, now: number) =>
    sql<OAuthState>`
      DELETE FROM oauth_states WHERE id = ${id}
      RETURNING
        id,
        service,
        intent,
        account_id AS accountId,
        code_verifier AS codeVerifier,
        nonce_hash AS nonceHash,
        tz,
        requested_scopes AS requestedScopes,
        return_to AS returnTo,
        created_at AS createdAt,
        expires_at AS expiresAt
    `.pipe(
      Effect.mapError(databaseError("Failed to consume the OAuth state")),
      Effect.map((rows): OAuthState | null => {
        const state = rows[0];

        return state && state.expiresAt > now ? state : null;
      }),
    );

  /** The nightly sweep for states whose callback never arrived. */
  const removeExpired = (now: number) =>
    sql<{ id: string }>`
      DELETE FROM oauth_states WHERE expires_at <= ${now} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the expired OAuth states")),
      Effect.map((rows) => rows.length),
    );

  return { create, consume, removeExpired };
});

export interface OAuthStatesService {
  readonly create: (
    input: NewOAuthState,
    now: number,
  ) => Effect.Effect<OAuthState, UpstreamError>;
  readonly consume: (
    id: string,
    now: number,
  ) => Effect.Effect<OAuthState | null, UpstreamError>;
  readonly removeExpired: (now: number) => Effect.Effect<number, UpstreamError>;
}

export class OAuthStates extends Context.Service<
  OAuthStates,
  OAuthStatesService
>()("spotistats/db/OAuthStates") {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
