import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";
import { ulid } from "~/lib/ulid";

import { databaseError, firstRow } from "./error";

/**
 * Accounts: the person, independent of the services they sign in with.
 *
 * Email, tokens and external names belong to `identities`; an account only
 * holds what is true no matter how someone signed in, so deleting a connection
 * never touches it.
 */
export interface Account {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  /** IANA name, used for every day and hour in the UI (ARCHITECTURE §4). */
  readonly timezone: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastSeenAt: number;
  /**
   * Set by a soft delete. `byId` filters these rows out, so a deleted account
   * can never resolve a session; the timestamp survives for the sweep and the
   * admin endpoints, which read the column directly.
   */
  readonly deletedAt: number | null;
}

export interface NewAccount {
  readonly displayName: string;
  readonly avatarUrl?: string | null;
  /** Defaults to `UTC` when the browser could not tell us. */
  readonly timezone?: string;
}

/**
 * `last_seen_at` is rewritten at most hourly, so a burst of requests cannot
 * turn every API call into a write (ARCHITECTURE §5).
 */
const lastSeenIntervalMs = 3_600_000;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const create = (input: NewAccount, now: number) =>
    sql<Account>`
      INSERT INTO accounts
        (id, display_name, avatar_url, timezone, created_at, updated_at, last_seen_at, deleted_at)
      VALUES
        (${ulid()}, ${input.displayName}, ${input.avatarUrl ?? null}, ${input.timezone ?? "UTC"}, ${now}, ${now}, ${now}, NULL)
      RETURNING
        id,
        display_name AS displayName,
        avatar_url AS avatarUrl,
        timezone,
        created_at AS createdAt,
        updated_at AS updatedAt,
        last_seen_at AS lastSeenAt,
        deleted_at AS deletedAt
    `.pipe(
      Effect.mapError(databaseError("Failed to create the account")),
      Effect.flatMap(firstRow<Account>("Failed to create the account")),
    );

  const byId = (id: string) =>
    sql<Account>`
      SELECT
        id,
        display_name AS displayName,
        avatar_url AS avatarUrl,
        timezone,
        created_at AS createdAt,
        updated_at AS updatedAt,
        last_seen_at AS lastSeenAt,
        deleted_at AS deletedAt
      FROM accounts
      WHERE id = ${id} AND deleted_at IS NULL
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the account")),
      Effect.map((rows): Account | null => rows[0] ?? null),
    );

  const setDisplayName = (id: string, displayName: string, now: number) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET display_name = ${displayName}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to rename the account")),
      Effect.map((rows) => rows.length > 0),
    );

  const setAvatarUrl = (id: string, avatarUrl: string | null, now: number) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET avatar_url = ${avatarUrl}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the account's avatar")),
      Effect.map((rows) => rows.length > 0),
    );

  const setTimezone = (id: string, timezone: string, now: number) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET timezone = ${timezone}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the account's timezone")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Records activity, at most once an hour. Returns whether it wrote: the
   * hourly session rollover (T05) piggy-backs on that answer to decide if the
   * account was already touched.
   */
  const touchLastSeen = (id: string, now: number) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET last_seen_at = ${now}
      WHERE id = ${id} AND last_seen_at <= ${now - lastSeenIntervalMs}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to record account activity")),
      Effect.map((rows) => rows.length > 0),
    );

  const softDelete = (id: string, now: number) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET deleted_at = ${now}, updated_at = ${now}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to delete the account")),
      Effect.map((rows) => rows.length > 0),
    );

  /** A hard delete, for T41's contract; cascade removes everything owned. */
  const remove = (id: string) =>
    sql<{ id: string }>`
      DELETE FROM accounts WHERE id = ${id} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to remove the account")),
      Effect.map((rows) => rows.length > 0),
    );

  return {
    create,
    byId,
    setDisplayName,
    setAvatarUrl,
    setTimezone,
    touchLastSeen,
    softDelete,
    remove,
  };
});

export interface AccountsService {
  readonly create: (
    input: NewAccount,
    now: number,
  ) => Effect.Effect<Account, UpstreamError>;
  readonly byId: (id: string) => Effect.Effect<Account | null, UpstreamError>;
  readonly setDisplayName: (
    id: string,
    displayName: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setAvatarUrl: (
    id: string,
    avatarUrl: string | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setTimezone: (
    id: string,
    timezone: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly touchLastSeen: (
    id: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly softDelete: (
    id: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly remove: (id: string) => Effect.Effect<boolean, UpstreamError>;
}

export class Accounts extends Context.Service<Accounts, AccountsService>()(
  "spotistats/db/Accounts",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
