import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";

import { databaseError } from "./error";

/**
 * Usernames: the keys of `/@name` (ARCHITECTURE §11).
 *
 * A name is never reused by accident. A rename keeps the old row as
 * `redirect` until `hold_until`, and a deleted account's name is `held` for
 * the same 30 days; after that the nightly sweep deletes the row and the name
 * is free again.
 */
export type UsernameStatus = "active" | "redirect" | "held";

export interface Username {
  readonly name: string;
  readonly accountId: string | null;
  readonly status: UsernameStatus;
  /** The new name, while `status = "redirect"`. */
  readonly redirectTo: string | null;
  /** A `redirect` or `held` name is unavailable until this time. */
  readonly holdUntil: number | null;
  readonly createdAt: number;
}

/**
 * The answer to a rename. "Taken" is an expected race after `isAvailable`,
 * so it is a result rather than a database error that would become a 5xx.
 */
export type RenameResult =
  | { readonly _tag: "renamed"; readonly from: Username; readonly to: Username }
  | { readonly _tag: "taken" }
  | { readonly _tag: "no-name" };

const columns = `
  name,
  account_id AS accountId,
  status,
  redirect_to AS redirectTo,
  hold_until AS holdUntil,
  created_at AS createdAt
`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const byName = (name: string) =>
    sql<Username>`
      SELECT ${sql.literal(columns)}
      FROM usernames
      WHERE name = ${name}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the username")),
      Effect.map((rows): Username | null => rows[0] ?? null),
    );

  const byAccount = (accountId: string) =>
    sql<Username>`
      SELECT ${sql.literal(columns)}
      FROM usernames
      WHERE account_id = ${accountId} AND status = 'active'
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the account's username")),
      Effect.map((rows): Username | null => rows[0] ?? null),
    );

  /**
   * Claims a name. Returns the row, or `null` when someone else holds it.
   *
   * The availability check and the write are one statement: a concurrent
   * claim loses on the primary key instead of passing a stale check. Freeing a
   * `redirect` or `held` name happens in the same statement once its hold has
   * expired, so no sweep is needed before a claim can succeed.
   *
   * The SELECT also refuses to claim a second name for an account that already
   * has an active one. The partial unique index would otherwise reject the row
   * with a database error; returning null is the `taken` outcome the caller
   * already handles.
   */
  const claim = (name: string, accountId: string, now: number) =>
    sql<Username>`
      INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at)
      SELECT ${name}, ${accountId}, 'active', NULL, NULL, ${now}
      WHERE NOT EXISTS (
        SELECT 1 FROM usernames
        WHERE account_id = ${accountId} AND status = 'active' AND name <> ${name}
      )
      ON CONFLICT (name) DO UPDATE SET
        account_id = excluded.account_id,
        status = 'active',
        redirect_to = NULL,
        hold_until = NULL
      WHERE
        (usernames.status IN ('redirect', 'held')
          AND (usernames.hold_until IS NULL OR usernames.hold_until <= ${now}))
        OR (usernames.status = 'active' AND usernames.account_id = excluded.account_id)
      RETURNING ${sql.literal(columns)}
    `.pipe(
      Effect.mapError(databaseError("Failed to claim the username")),
      Effect.map((rows): Username | null => rows[0] ?? null),
    );

  /** Whether a name could be claimed. Check-only; `claim` is authoritative. */
  const isAvailable = (name: string, now: number) =>
    sql<{ name: string }>`
      SELECT name
      FROM usernames
      WHERE name = ${name} AND (status = 'active' OR hold_until > ${now})
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to check the username")),
      Effect.map((rows) => rows.length === 0),
    );

  /**
   * Moves an account to a new name, leaving the old one as a redirect.
   *
   * `claim` and a rename resolve the target the same way, so a name whose
   * hold has expired is reusable whether or not the nightly sweep has run yet.
   * The redirect runs before the claim because the partial unique index allows
   * one active name per account: the old row has to stop being active before
   * the new one starts. Both travel in one batch, which D1 runs as a
   * transaction, and the redirect is guarded on the target being free, so a
   * name another account holds changes nothing at all. Nothing throws in that
   * case.
   *
   * The claim also refuses to run while the account still has an active name.
   * If a concurrent rename (or a lost race on the redirect) left one behind,
   * the insert matches nothing instead of violating the index and surfacing as
   * a 500.
   */
  const rename = (
    accountId: string,
    to: string,
    now: number,
    redirectUntil: number,
  ) =>
    Effect.gen(function* () {
      const from = yield* byAccount(accountId);

      if (!from) return { _tag: "no-name" } as const;

      const [redirected, claimed] = yield* sql.batch([
        sql<Username>`
          UPDATE usernames
          SET status = 'redirect', redirect_to = ${to}, hold_until = ${redirectUntil}
          WHERE name = ${from.name}
            AND account_id = ${accountId}
            AND status = 'active'
            AND name <> ${to}
            AND NOT EXISTS (
              SELECT 1 FROM usernames
              WHERE name = ${to} AND (status = 'active' OR hold_until > ${now})
            )
          RETURNING ${sql.literal(columns)}
        `,
        sql<Username>`
          INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at)
          SELECT ${to}, ${accountId}, 'active', NULL, NULL, ${now}
          WHERE NOT EXISTS (
            SELECT 1 FROM usernames
            WHERE account_id = ${accountId} AND status = 'active' AND name <> ${to}
          )
          ON CONFLICT (name) DO UPDATE SET
            account_id = excluded.account_id,
            status = 'active',
            redirect_to = NULL,
            hold_until = NULL,
            created_at = excluded.created_at
          WHERE usernames.status IN ('redirect', 'held')
            AND (usernames.hold_until IS NULL OR usernames.hold_until <= ${now})
          RETURNING ${sql.literal(columns)}
        `,
      ]).pipe(Effect.mapError(databaseError("Failed to rename the account")));

      const next = claimed[0];

      // The redirect is the guard: when the target was not free it matched
      // nothing, the claim wrote nothing and the account keeps its name.
      if (!next) return { _tag: "taken" } as const;

      return {
        _tag: "renamed",
        from: redirected[0] ?? from,
        to: next,
      } as const;
    });

  /**
   * Hands an active name to another account when the accounts merge (T22).
   *
   * The one-active-name index is the guard: an account that already holds a
   * name makes the update match nothing, so the caller holds the name instead
   * of leaving the database to reject it. The write is a single statement, so
   * the check cannot be raced between two calls.
   */
  const transfer = (
    name: string,
    fromAccountId: string,
    toAccountId: string,
  ) =>
    sql<Username>`
      UPDATE usernames
      SET account_id = ${toAccountId}
      WHERE name = ${name}
        AND account_id = ${fromAccountId}
        AND status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM usernames
          WHERE account_id = ${toAccountId} AND status = 'active'
        )
      RETURNING ${sql.literal(columns)}
    `.pipe(
      Effect.mapError(databaseError("Failed to transfer the username")),
      Effect.map((rows): Username | null => rows[0] ?? null),
    );

  /** Releases a name when its account is deleted; it stays held for 30 days. */
  const release = (name: string, holdUntil: number) =>
    sql<{ name: string }>`
      UPDATE usernames
      SET status = 'held', account_id = NULL, redirect_to = NULL, hold_until = ${holdUntil}
      WHERE name = ${name} AND status = 'active'
      RETURNING name
    `.pipe(
      Effect.mapError(databaseError("Failed to release the username")),
      Effect.map((rows) => rows.length > 0),
    );

  /** The nightly sweep; returns how many names became free again. */
  const releaseExpired = (now: number) =>
    sql<{ name: string }>`
      DELETE FROM usernames
      WHERE status IN ('redirect', 'held')
        AND (hold_until IS NULL OR hold_until <= ${now})
      RETURNING name
    `.pipe(
      Effect.mapError(databaseError("Failed to release the expired usernames")),
      Effect.map((rows) => rows.length),
    );

  return {
    byName,
    byAccount,
    claim,
    isAvailable,
    rename,
    transfer,
    release,
    releaseExpired,
  };
});

export interface UsernamesService {
  readonly byName: (name: string) => Effect.Effect<Username | null, UpstreamError>;
  readonly byAccount: (
    accountId: string,
  ) => Effect.Effect<Username | null, UpstreamError>;
  readonly claim: (
    name: string,
    accountId: string,
    now: number,
  ) => Effect.Effect<Username | null, UpstreamError>;
  readonly isAvailable: (
    name: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly rename: (
    accountId: string,
    to: string,
    now: number,
    redirectUntil: number,
  ) => Effect.Effect<RenameResult, UpstreamError>;
  /** Gives an active name to another account (T22); null when it could not move. */
  readonly transfer: (
    name: string,
    fromAccountId: string,
    toAccountId: string,
  ) => Effect.Effect<Username | null, UpstreamError>;
  readonly release: (
    name: string,
    holdUntil: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly releaseExpired: (now: number) => Effect.Effect<number, UpstreamError>;
}

export class Usernames extends Context.Service<Usernames, UsernamesService>()(
  "spotistats/db/Usernames",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
