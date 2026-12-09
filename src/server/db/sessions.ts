import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";

import { databaseError, firstRow } from "./error";

/**
 * Sessions: the server side of the `ss_session` cookie.
 *
 * `id` is the SHA-256 hex of the cookie token, never the token itself, so a
 * leaked database cannot be replayed as a signed-in browser (ARCHITECTURE §5).
 */
export interface Session {
  /** SHA-256 hex of the cookie value. */
  readonly id: string;
  readonly accountId: string;
  readonly createdAt: number;
  /** A rolling 30 days, extended at most hourly. */
  readonly expiresAt: number;
  readonly lastSeenAt: number;
  readonly userAgent: string | null;
}

export interface NewSession {
  readonly id: string;
  readonly accountId: string;
  readonly expiresAt: number;
  readonly userAgent?: string | null;
}

/** `expires_at` moves forward at most once an hour (ARCHITECTURE §5). */
const rollIntervalMs = 3_600_000;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const create = (input: NewSession, now: number) =>
    sql<Session>`
      INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at, user_agent)
      VALUES (${input.id}, ${input.accountId}, ${now}, ${input.expiresAt}, ${now}, ${input.userAgent ?? null})
      RETURNING
        id,
        account_id AS accountId,
        created_at AS createdAt,
        expires_at AS expiresAt,
        last_seen_at AS lastSeenAt,
        user_agent AS userAgent
    `.pipe(
      Effect.mapError(databaseError("Failed to create the session")),
      Effect.flatMap(firstRow<Session>("Failed to create the session")),
    );

  /**
   * Reads a live session. An expired one is reported as absent, so no caller
   * can accidentally accept it by forgetting the comparison.
   */
  const byId = (id: string, now: number) =>
    sql<Session>`
      SELECT
        id,
        account_id AS accountId,
        created_at AS createdAt,
        expires_at AS expiresAt,
        last_seen_at AS lastSeenAt,
        user_agent AS userAgent
      FROM sessions
      WHERE id = ${id} AND expires_at > ${now}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the session")),
      Effect.map((rows): Session | null => rows[0] ?? null),
    );

  /** Extends a session's life at most once an hour; true when it wrote. */
  const touch = (id: string, now: number, expiresAt: number) =>
    sql<{ id: string }>`
      UPDATE sessions
      SET last_seen_at = ${now}, expires_at = ${expiresAt}
      WHERE id = ${id} AND last_seen_at <= ${now - rollIntervalMs}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to extend the session")),
      Effect.map((rows) => rows.length > 0),
    );

  const remove = (id: string) =>
    sql<{ id: string }>`
      DELETE FROM sessions WHERE id = ${id} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the session")),
      Effect.map((rows) => rows.length > 0),
    );

  /** Every session of one account: account deletion and "sign out everywhere". */
  const removeByAccount = (accountId: string) =>
    sql<{ id: string }>`
      DELETE FROM sessions WHERE account_id = ${accountId} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the account's sessions")),
      Effect.map((rows) => rows.length),
    );

  /** The nightly sweep; an expired session can never be used again anyway. */
  const removeExpired = (now: number) =>
    sql<{ id: string }>`
      DELETE FROM sessions WHERE expires_at <= ${now} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the expired sessions")),
      Effect.map((rows) => rows.length),
    );

  return { create, byId, touch, remove, removeByAccount, removeExpired };
});

export interface SessionsService {
  readonly create: (
    input: NewSession,
    now: number,
  ) => Effect.Effect<Session, UpstreamError>;
  readonly byId: (
    id: string,
    now: number,
  ) => Effect.Effect<Session | null, UpstreamError>;
  readonly touch: (
    id: string,
    now: number,
    expiresAt: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly remove: (id: string) => Effect.Effect<boolean, UpstreamError>;
  readonly removeByAccount: (
    accountId: string,
  ) => Effect.Effect<number, UpstreamError>;
  readonly removeExpired: (now: number) => Effect.Effect<number, UpstreamError>;
}

export class Sessions extends Context.Service<Sessions, SessionsService>()(
  "spotistats/db/Sessions",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
