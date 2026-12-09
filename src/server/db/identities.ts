import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { UpstreamError } from "~/api";
import { ulid } from "~/lib/ulid";

import { databaseError } from "./error";

/**
 * Identities: one row per service account someone signed in with.
 *
 * The service is a string because `ServiceId` belongs to the service
 * abstraction (T10); this table stores whatever that layer accepts. Tokens are
 * already sealed by the time they reach here (`_enc` columns are opaque).
 */
export interface Identity {
  readonly id: string;
  readonly accountId: string;
  readonly service: string;
  readonly externalUserId: string;
  readonly displayName: string | null;
  readonly email: string | null;
  /** Whether the provider itself vouched for the email; unknown means false. */
  readonly emailVerified: boolean;
  readonly avatarUrl: string | null;
  /** Space-separated granted scopes, as the provider returns them. */
  readonly scopes: string;
  readonly accessTokenEnc: string | null;
  readonly accessExpiresAt: number | null;
  /** Refresh token, Apple Music user token or Last.fm session key. */
  readonly refreshTokenEnc: string | null;
  readonly status: IdentityStatus;
  readonly historySync: HistorySync;
  readonly historyConsentedAt: number | null;
  /** Service-specific sync position: Spotify `after` ms, Last.fm `from` s. */
  readonly syncCursor: string | null;
  readonly nextSyncAfter: number;
  readonly lastSyncAt: number | null;
  readonly lastError: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** `reauth_required` keeps the plays we already have; it only stops syncing. */
export type IdentityStatus = "active" | "reauth_required" | "revoked";

/**
 * `paused` is set by the nightly job after six months without a visit, so a
 * dormant account stops costing upstream quota (ARCHITECTURE §3).
 */
export type HistorySync = "on" | "off" | "paused";

export interface NewIdentity {
  readonly accountId: string;
  readonly service: string;
  readonly externalUserId: string;
  readonly displayName?: string | null;
  readonly email?: string | null;
  readonly emailVerified?: boolean;
  readonly avatarUrl?: string | null;
  readonly scopes?: string;
  readonly accessTokenEnc?: string | null;
  readonly accessExpiresAt?: number | null;
  readonly refreshTokenEnc?: string | null;
  readonly historySync?: HistorySync;
  readonly historyConsentedAt?: number | null;
}

export interface LinkedIdentity {
  readonly identity: Identity;
  /** False when the provider account was already linked. */
  readonly created: boolean;
}

export interface TokenUpdate {
  readonly accessTokenEnc: string | null;
  readonly accessExpiresAt: number | null;
  /** Omitted when the provider did not rotate it. */
  readonly refreshTokenEnc?: string | null;
}

/** SQLite stores the flag as an integer; the repository exposes a boolean. */
interface IdentityRow extends Omit<Identity, "emailVerified"> {
  readonly emailVerified: number;
}

const toIdentity = (row: IdentityRow): Identity => ({
  ...row,
  emailVerified: row.emailVerified === 1,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const byExternal = (service: string, externalUserId: string) =>
    sql<IdentityRow>`
      SELECT
        id,
        account_id AS accountId,
        service,
        external_user_id AS externalUserId,
        display_name AS displayName,
        email,
        email_verified AS emailVerified,
        avatar_url AS avatarUrl,
        scopes,
        access_token_enc AS accessTokenEnc,
        access_expires_at AS accessExpiresAt,
        refresh_token_enc AS refreshTokenEnc,
        status,
        history_sync AS historySync,
        history_consented_at AS historyConsentedAt,
        sync_cursor AS syncCursor,
        next_sync_after AS nextSyncAfter,
        last_sync_at AS lastSyncAt,
        last_error AS lastError,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM identities
      WHERE service = ${service} AND external_user_id = ${externalUserId}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the identity")),
      Effect.map((rows): Identity | null =>
        rows[0] === undefined ? null : toIdentity(rows[0]),
      ),
    );

  /**
   * Links an identity, or returns the one already linked.
   *
   * The insert and the conflict check are one statement, so two callbacks
   * racing for the same provider account cannot create two rows: the loser
   * gets `created: false` and the winner's identity, which is exactly what
   * the OAuth callback (T11) needs to detect an account collision.
   */
  const link = (input: NewIdentity, now: number) =>
    Effect.gen(function* () {
      const inserted = yield* sql<IdentityRow>`
        INSERT INTO identities
          (id, account_id, service, external_user_id, display_name, email, email_verified,
           avatar_url, scopes,
           access_token_enc, access_expires_at, refresh_token_enc, status, history_sync,
           history_consented_at, sync_cursor, next_sync_after, last_sync_at, last_error,
           created_at, updated_at)
        VALUES
          (${ulid()}, ${input.accountId}, ${input.service}, ${input.externalUserId},
           ${input.displayName ?? null}, ${input.email ?? null},
           ${input.emailVerified === true ? 1 : 0}, ${input.avatarUrl ?? null},
           ${input.scopes ?? ""}, ${input.accessTokenEnc ?? null}, ${input.accessExpiresAt ?? null},
           ${input.refreshTokenEnc ?? null}, 'active', ${input.historySync ?? "off"},
           ${input.historyConsentedAt ?? null}, NULL, 0, NULL, NULL, ${now}, ${now})
        ON CONFLICT (service, external_user_id) DO NOTHING
        RETURNING
          id,
          account_id AS accountId,
          service,
          external_user_id AS externalUserId,
          display_name AS displayName,
          email,
          email_verified AS emailVerified,
          avatar_url AS avatarUrl,
          scopes,
          access_token_enc AS accessTokenEnc,
          access_expires_at AS accessExpiresAt,
          refresh_token_enc AS refreshTokenEnc,
          status,
          history_sync AS historySync,
          history_consented_at AS historyConsentedAt,
          sync_cursor AS syncCursor,
          next_sync_after AS nextSyncAfter,
          last_sync_at AS lastSyncAt,
          last_error AS lastError,
          created_at AS createdAt,
          updated_at AS updatedAt
      `.pipe(
        Effect.mapError(databaseError("Failed to link the identity")),
      );

      const created = inserted[0];

      if (created) {
        return {
          identity: toIdentity(created),
          created: true,
        } satisfies LinkedIdentity;
      }

      const existing = yield* byExternal(input.service, input.externalUserId);

      if (!existing) {
        return yield* new UpstreamError({
          service: "database",
          message: "Failed to link the identity: it vanished after the conflict",
          status: null,
        });
      }

      return { identity: existing, created: false } satisfies LinkedIdentity;
    });

  const byId = (id: string) =>
    sql<IdentityRow>`
      SELECT
        id, account_id AS accountId, service, external_user_id AS externalUserId,
        display_name AS displayName, email, email_verified AS emailVerified,
        avatar_url AS avatarUrl, scopes,
        access_token_enc AS accessTokenEnc, access_expires_at AS accessExpiresAt,
        refresh_token_enc AS refreshTokenEnc, status, history_sync AS historySync,
        history_consented_at AS historyConsentedAt, sync_cursor AS syncCursor,
        next_sync_after AS nextSyncAfter, last_sync_at AS lastSyncAt, last_error AS lastError,
        created_at AS createdAt, updated_at AS updatedAt
      FROM identities
      WHERE id = ${id}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the identity")),
      Effect.map((rows): Identity | null =>
        rows[0] === undefined ? null : toIdentity(rows[0]),
      ),
    );

  /** Every connection a signed-in user sees in Settings. */
  const listByAccount = (accountId: string) =>
    sql<IdentityRow>`
      SELECT
        id, account_id AS accountId, service, external_user_id AS externalUserId,
        display_name AS displayName, email, email_verified AS emailVerified,
        avatar_url AS avatarUrl, scopes,
        access_token_enc AS accessTokenEnc, access_expires_at AS accessExpiresAt,
        refresh_token_enc AS refreshTokenEnc, status, history_sync AS historySync,
        history_consented_at AS historyConsentedAt, sync_cursor AS syncCursor,
        next_sync_after AS nextSyncAfter, last_sync_at AS lastSyncAt, last_error AS lastError,
        created_at AS createdAt, updated_at AS updatedAt
      FROM identities
      WHERE account_id = ${accountId}
      ORDER BY created_at ASC, id ASC
    `.pipe(
      Effect.mapError(databaseError("Failed to list the account's identities")),
      Effect.map((rows): ReadonlyArray<Identity> => rows.map(toIdentity)),
    );

  /**
   * The 15-minute cron's work list: identities whose history sync is on, whose
   * tokens are healthy, and which are due. Ordered by urgency so a limited
   * batch always starts with the most overdue account.
   */
  const due = (now: number, limit: number, services?: readonly string[]) => {
    // A caller that already knows no service qualifies should not read every
    // row only to filter it; an empty list means there is nothing to sync.
    if (services !== undefined && services.length === 0) {
      return Effect.succeed([] as ReadonlyArray<Identity>);
    }

    // The sync scheduler asks only for services that are on and have history,
    // so a disabled service's rows are never selected (and never modified).
    const filter =
      services === undefined
        ? sql``
        : sql`AND ${sql.in("service", [...services])}`;

    return sql<IdentityRow>`
      SELECT
        identities.id,
        identities.account_id AS accountId,
        identities.service,
        identities.external_user_id AS externalUserId,
        identities.display_name AS displayName,
        identities.email,
        identities.email_verified AS emailVerified,
        identities.avatar_url AS avatarUrl,
        identities.scopes,
        identities.access_token_enc AS accessTokenEnc,
        identities.access_expires_at AS accessExpiresAt,
        identities.refresh_token_enc AS refreshTokenEnc,
        identities.status,
        identities.history_sync AS historySync,
        identities.history_consented_at AS historyConsentedAt,
        identities.sync_cursor AS syncCursor,
        identities.next_sync_after AS nextSyncAfter,
        identities.last_sync_at AS lastSyncAt,
        identities.last_error AS lastError,
        identities.created_at AS createdAt,
        identities.updated_at AS updatedAt
      FROM identities
      INNER JOIN accounts ON accounts.id = identities.account_id
      WHERE identities.history_sync = 'on'
        AND identities.status = 'active'
        AND identities.next_sync_after <= ${now}
        AND accounts.deleted_at IS NULL
        ${filter}
      ORDER BY identities.next_sync_after ASC, identities.id ASC
      LIMIT ${limit}
    `.pipe(
      Effect.mapError(databaseError("Failed to list the due identities")),
      Effect.map((rows): ReadonlyArray<Identity> => rows.map(toIdentity)),
    );
  };

  const updateProfile = (
    id: string,
    profile: {
      readonly displayName: string | null;
      readonly email: string | null;
      readonly emailVerified: boolean;
      readonly avatarUrl: string | null;
    },
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET
        display_name = ${profile.displayName},
        email = ${profile.email},
        email_verified = ${profile.emailVerified ? 1 : 0},
        avatar_url = ${profile.avatarUrl},
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the identity's profile")),
      Effect.map((rows) => rows.length > 0),
    );

  const updateTokens = (id: string, tokens: TokenUpdate, now: number) =>
    sql<{ id: string }>`
      UPDATE identities
      SET
        access_token_enc = ${tokens.accessTokenEnc},
        access_expires_at = ${tokens.accessExpiresAt},
        refresh_token_enc = COALESCE(${tokens.refreshTokenEnc ?? null}, refresh_token_enc),
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to store the identity's tokens")),
      Effect.map((rows) => rows.length > 0),
    );

  const updateScopes = (id: string, scopes: string, now: number) =>
    sql<{ id: string }>`
      UPDATE identities
      SET scopes = ${scopes}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the identity's scopes")),
      Effect.map((rows) => rows.length > 0),
    );

  const setStatus = (
    id: string,
    status: IdentityStatus,
    lastError: string | null,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET status = ${status}, last_error = ${lastError}, updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the identity's status")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Turning history sync on records consent once and keeps it: turning it off
   * later must not erase the fact that the user agreed.
   */
  const setHistorySync = (
    id: string,
    historySync: HistorySync,
    consentedAt: number | null,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET
        history_sync = ${historySync},
        history_consented_at = COALESCE(${consentedAt}, history_consented_at),
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to update the identity's sync setting")),
      Effect.map((rows) => rows.length > 0),
    );

  const recordSyncSuccess = (
    id: string,
    sync: { readonly cursor: string | null; readonly nextSyncAfter: number },
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET
        sync_cursor = ${sync.cursor},
        last_sync_at = ${now},
        next_sync_after = ${sync.nextSyncAfter},
        last_error = NULL,
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to record the sync")),
      Effect.map((rows) => rows.length > 0),
    );

  const recordSyncFailure = (
    id: string,
    failure: { readonly message: string; readonly nextSyncAfter: number },
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET
        last_error = ${failure.message},
        next_sync_after = ${failure.nextSyncAfter},
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to record the sync failure")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * The inverse of the nightly pause: an account that has been seen since the
   * cutoff gets its connections back. The scheduler runs this before selecting
   * the due rows, so "resumes on the next visit" costs no write on a normal
   * visit and no second writer of `history_sync`.
   */
  const resumeRecentlySeen = (
    lastSeenAfter: number,
    now: number,
    services: readonly string[],
  ) => {
    // Only the services the engine can actually sync now: resuming a disabled
    // one would modify its row for a sync that cannot run (T13 acceptance).
    if (services.length === 0) return Effect.succeed(0);

    return sql<{ id: string }>`
      UPDATE identities
      SET history_sync = 'on', updated_at = ${now}
      WHERE history_sync = 'paused'
        AND ${sql.in("service", [...services])}
        AND account_id IN (
          SELECT id FROM accounts
          WHERE last_seen_at >= ${lastSeenAfter} AND deleted_at IS NULL
        )
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to resume the paused history syncs")),
      Effect.map((rows) => rows.length),
    );
  };

  /**
   * Credentials that lapse before `before`. Only services whose token the
   * server cannot refresh are asked for, because a refreshable access token
   * expires every hour and would otherwise be flagged every night.
   */
  const expiringAccessTokens = (services: readonly string[], before: number) =>
    sql<IdentityRow>`
      SELECT
        id, account_id AS accountId, service, external_user_id AS externalUserId,
        display_name AS displayName, email, email_verified AS emailVerified,
        avatar_url AS avatarUrl, scopes,
        access_token_enc AS accessTokenEnc, access_expires_at AS accessExpiresAt,
        refresh_token_enc AS refreshTokenEnc, status, history_sync AS historySync,
        history_consented_at AS historyConsentedAt, sync_cursor AS syncCursor,
        next_sync_after AS nextSyncAfter, last_sync_at AS lastSyncAt, last_error AS lastError,
        created_at AS createdAt, updated_at AS updatedAt
      FROM identities
      WHERE status = 'active'
        AND access_expires_at IS NOT NULL
        AND access_expires_at <= ${before}
        AND ${sql.in("service", [...services])}
      ORDER BY access_expires_at ASC, id ASC
    `.pipe(
      Effect.mapError(databaseError("Failed to list the expiring credentials")),
      Effect.map((rows): ReadonlyArray<Identity> => rows.map(toIdentity)),
    );

  /** The nightly auto-pause; returns how many identities were paused. */
  const pauseInactive = (
    lastSeenBefore: number,
    now: number,
    services: readonly string[],
  ) => {
    // A disabled service is skipped by cron and left exactly as it is, so the
    // sweep only pauses the connections whose service is on (ARCHITECTURE §9).
    if (services.length === 0) return Effect.succeed(0);

    return sql<{ id: string }>`
      UPDATE identities
      SET history_sync = 'paused', updated_at = ${now}
      WHERE history_sync = 'on'
        AND ${sql.in("service", [...services])}
        AND account_id IN (
          SELECT id FROM accounts
          WHERE last_seen_at < ${lastSeenBefore} AND deleted_at IS NULL
        )
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to pause inactive history syncs")),
      Effect.map((rows) => rows.length),
    );
  };

  /**
   * Hands every connection of one account to another when the accounts merge
   * (T22). The unique (service, external_user_id) key is global, so a moved row
   * can never collide with one the survivor already holds: a provider account
   * exists once, which is why the merge was offered in the first place.
   */
  const moveToAccount = (
    fromAccountId: string,
    toAccountId: string,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE identities
      SET account_id = ${toAccountId}, updated_at = ${now}
      WHERE account_id = ${fromAccountId}
      RETURNING id
    `.pipe(
      Effect.mapError(
        databaseError("Failed to move the account's identities"),
      ),
      Effect.map((rows) => rows.length),
    );

  const remove = (id: string) =>
    sql<{ id: string }>`
      DELETE FROM identities WHERE id = ${id} RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to remove the identity")),
      Effect.map((rows) => rows.length > 0),
    );

  return {
    link,
    byId,
    byExternal,
    listByAccount,
    due,
    updateProfile,
    updateTokens,
    updateScopes,
    setStatus,
    setHistorySync,
    recordSyncSuccess,
    recordSyncFailure,
    resumeRecentlySeen,
    expiringAccessTokens,
    pauseInactive,
    moveToAccount,
    remove,
  };
});

export interface IdentitiesService {
  readonly link: (
    input: NewIdentity,
    now: number,
  ) => Effect.Effect<LinkedIdentity, UpstreamError>;
  readonly byId: (id: string) => Effect.Effect<Identity | null, UpstreamError>;
  readonly byExternal: (
    service: string,
    externalUserId: string,
  ) => Effect.Effect<Identity | null, UpstreamError>;
  readonly listByAccount: (
    accountId: string,
  ) => Effect.Effect<ReadonlyArray<Identity>, UpstreamError>;
  readonly due: (
    now: number,
    limit: number,
    /** Only these services; omitted means every service. */
    services?: readonly string[],
  ) => Effect.Effect<ReadonlyArray<Identity>, UpstreamError>;
  readonly updateProfile: (
    id: string,
    profile: {
      readonly displayName: string | null;
      readonly email: string | null;
      readonly emailVerified: boolean;
      readonly avatarUrl: string | null;
    },
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly updateTokens: (
    id: string,
    tokens: TokenUpdate,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly updateScopes: (
    id: string,
    scopes: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setStatus: (
    id: string,
    status: IdentityStatus,
    lastError: string | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setHistorySync: (
    id: string,
    historySync: HistorySync,
    consentedAt: number | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly recordSyncSuccess: (
    id: string,
    sync: { readonly cursor: string | null; readonly nextSyncAfter: number },
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly recordSyncFailure: (
    id: string,
    failure: { readonly message: string; readonly nextSyncAfter: number },
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly resumeRecentlySeen: (
    lastSeenAfter: number,
    now: number,
    /** Only these services; an empty list resumes nothing. */
    services: readonly string[],
  ) => Effect.Effect<number, UpstreamError>;
  readonly expiringAccessTokens: (
    services: readonly string[],
    before: number,
  ) => Effect.Effect<ReadonlyArray<Identity>, UpstreamError>;
  readonly pauseInactive: (
    lastSeenBefore: number,
    now: number,
    /** Only these services; an empty list pauses nothing. */
    services: readonly string[],
  ) => Effect.Effect<number, UpstreamError>;
  /** Moves every connection of one account to another (T22); returns how many. */
  readonly moveToAccount: (
    fromAccountId: string,
    toAccountId: string,
    now: number,
  ) => Effect.Effect<number, UpstreamError>;
  readonly remove: (id: string) => Effect.Effect<boolean, UpstreamError>;
}

export class Identities extends Context.Service<Identities, IdentitiesService>()(
  "spotistats/db/Identities",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
