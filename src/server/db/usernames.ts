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
   */
  const claim = (name: string, accountId: string, now: number) =>
    sql<Username>`
      INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at)
      VALUES (${name}, ${accountId}, 'active', NULL, NULL, ${now})
      ON CONFLICT (name) DO UPDATE SET
        account_id = excluded.account_id,
        status = 'active',
        redirect_to = NULL,
        hold_until = NULL
      WHERE
        (usernames.status IN ('redirect', 'held') AND usernames.hold_until <= ${now})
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
   * The claim and the redirect travel in one batch, which D1 runs as a
   * transaction: when the name belongs to someone else the claim writes
   * nothing, the redirect's `EXISTS` guard sees no active name and the
   * account keeps its current one. Nothing throws in that case.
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

      const [claimed, redirected] = yield* sql.batch([
        sql<Username>`
          INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at)
          VALUES (${to}, ${accountId}, 'active', NULL, NULL, ${now})
          ON CONFLICT (name) DO UPDATE SET
            account_id = excluded.account_id,
            status = 'active',
            redirect_to = NULL,
            hold_until = NULL,
            created_at = excluded.created_at
          WHERE usernames.status IN ('redirect', 'held') AND usernames.hold_until <= ${now}
          RETURNING ${sql.literal(columns)}
        `,
        sql<Username>`
          UPDATE usernames
          SET status = 'redirect', redirect_to = ${to}, hold_until = ${redirectUntil}
          WHERE name = ${from.name}
            AND account_id = ${accountId}
            AND status = 'active'
            AND EXISTS (
              SELECT 1 FROM usernames
              WHERE name = ${to} AND account_id = ${accountId} AND status = 'active'
            )
          RETURNING ${sql.literal(columns)}
        `,
      ]).pipe(Effect.mapError(databaseError("Failed to rename the account")));

      const next = claimed[0];

      if (!next) return { _tag: "taken" } as const;

      // The claim just wrote `to` for this account, so the guard holds; the
      // pre-read row is only a fallback for a concurrent rename of the same
      // account, which cannot happen through one session.
      return {
        _tag: "renamed",
        from: redirected[0] ?? from,
        to: next,
      } as const;
    });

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
      WHERE status IN ('redirect', 'held') AND hold_until <= ${now}
      RETURNING name
    `.pipe(
      Effect.mapError(databaseError("Failed to release the expired usernames")),
      Effect.map((rows) => rows.length),
    );

  return { byName, byAccount, claim, isAvailable, rename, release, releaseExpired };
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
