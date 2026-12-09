import { Effect } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import { UpstreamError } from "~/api";
import { ulid } from "~/lib/ulid";

import { databaseError } from "../db/error";
import type { HistoryPlay } from "../services/model";

/**
 * Reading the legacy Spotify tables for the cutover (T37).
 *
 * MIGRATION.md is the source of truth for the mapping. Nothing here reads
 * `raw_json` and nothing writes to a legacy table: the old data is the backup
 * of last resort until T41 drops it, so the migration only ever selects.
 *
 * The functions take the global D1 `SqlClient` rather than living behind a
 * repository service: they exist for one admin-only run and are tested on the
 * same driver the Worker uses, the way `insights.ts` is.
 */

export interface LegacyUser {
  readonly spotifyUserId: string;
  readonly displayName: string | null;
  /** The legacy sync switch; disabled users keep their history but stop syncing. */
  readonly enabled: boolean;
  readonly consentedAt: number;
  readonly createdAt: number;
  readonly lastReadAt: number;
  /** Null when the legacy account has no token row. */
  readonly refreshToken: string | null;
  readonly scopes: string | null;
  readonly cursorMs: number | null;
  readonly lastSyncAt: number | null;
  readonly lastError: string | null;
  readonly nextSyncAfter: number | null;
}

/** A page's keyset position: the last row of the previous page. */
export interface LegacyCursor {
  readonly playedAtMs: number;
  readonly id: string;
}

export interface LegacyPage {
  readonly plays: ReadonlyArray<HistoryPlay>;
  /** Null on the last page. */
  readonly nextCursor: LegacyCursor | null;
}

export interface LegacyPlan {
  readonly listens: number;
  readonly listeningMs: number;
}

export interface LegacyImportResult {
  readonly accountId: string;
  /** False when an identity for this Spotify user already existed. */
  readonly created: boolean;
}

interface UserRow {
  spotifyUserId: string;
  displayName: string | null;
  enabled: number;
  consentedAt: number;
  createdAt: number;
  lastReadAt: number;
  refreshToken: string | null;
  scopes: string | null;
  cursorMs: number | null;
  lastSyncAt: number | null;
  lastError: string | null;
  nextSyncAfter: number | null;
}

interface PlanRow {
  listens: number;
  listeningMs: number;
}

interface ListenRow {
  id: string;
  playedAtMs: number;
  spotifyTrackId: string;
  name: string;
  albumName: string | null;
  artistNames: string | null;
  durationMs: number | null;
  externalUrl: string | null;
  imageUrl: string | null;
}

interface PageOptions {
  readonly after: LegacyCursor | null;
  readonly limit: number;
}

/** The display name a legacy row with no name still needs in Settings. */
const fallbackDisplayName = "Spotistats listener";

/** The artist display name the old app fell back to when a track had none. */
const fallbackArtist = "Unknown artist";

/**
 * Recovers the artist list from the legacy `artist_names` column.
 *
 * The old ingest joined the API's artists with `", "` (tracking.ts), so that
 * is the only inverse available without `raw_json`, which the migration is
 * forbidden to read. An artist whose own name contains that sequence (for
 * example "Tyler, The Creator") is therefore split in two; the primary artist
 * stays correct, which is what matching and dedupe use.
 */
export const splitArtistNames = (value: string | null): ReadonlyArray<string> => {
  const names =
    value === null
      ? []
      : value
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== "");

  return names.length === 0 ? [fallbackArtist] : names;
};

/** Every legacy user, in the deterministic order the coordinator walks. */
export const listLegacyUserIds = (
  sql: SqlClient,
): Effect.Effect<ReadonlyArray<string>, UpstreamError> =>
  sql<{ spotifyUserId: string }>`
    SELECT spotify_user_id AS spotifyUserId
    FROM spotify_tracking_users
    ORDER BY spotify_user_id ASC
  `.pipe(
    Effect.mapError(databaseError("Failed to list the legacy users")),
    Effect.map((rows) => rows.map((row) => row.spotifyUserId)),
  );

export const legacyUserExists = (
  sql: SqlClient,
  spotifyUserId: string,
): Effect.Effect<boolean, UpstreamError> =>
  sql<{ spotifyUserId: string }>`
    SELECT spotify_user_id AS spotifyUserId
    FROM spotify_tracking_users
    WHERE spotify_user_id = ${spotifyUserId}
    LIMIT 1
  `.pipe(
    Effect.mapError(databaseError("Failed to read the legacy user")),
    Effect.map((rows) => rows.length > 0),
  );

export const readLegacyUser = (
  sql: SqlClient,
  spotifyUserId: string,
): Effect.Effect<LegacyUser | null, UpstreamError> =>
  sql<UserRow>`
    SELECT
      u.spotify_user_id AS spotifyUserId,
      u.display_name AS displayName,
      u.enabled AS enabled,
      u.consented_at AS consentedAt,
      u.created_at AS createdAt,
      u.last_read_at AS lastReadAt,
      t.refresh_token AS refreshToken,
      t.scope AS scopes,
      s.last_played_at_ms AS cursorMs,
      s.last_success_at AS lastSyncAt,
      s.last_error AS lastError,
      s.next_sync_after AS nextSyncAfter
    FROM spotify_tracking_users u
    LEFT JOIN spotify_tokens t ON t.spotify_user_id = u.spotify_user_id
    LEFT JOIN spotify_sync_state s ON s.spotify_user_id = u.spotify_user_id
    WHERE u.spotify_user_id = ${spotifyUserId}
    LIMIT 1
  `.pipe(
    Effect.mapError(databaseError("Failed to read the legacy user")),
    Effect.map((rows): LegacyUser | null => {
      const row = rows[0];

      if (!row) return null;

      return {
        spotifyUserId: row.spotifyUserId,
        displayName: row.displayName,
        enabled: row.enabled === 1,
        consentedAt: row.consentedAt,
        createdAt: row.createdAt,
        lastReadAt: row.lastReadAt,
        refreshToken: row.refreshToken,
        scopes: row.scopes,
        cursorMs: row.cursorMs,
        lastSyncAt: row.lastSyncAt,
        lastError: row.lastError,
        nextSyncAfter: row.nextSyncAfter,
      };
    }),
  );

/** The expected shape of the user's history, read before any page is copied. */
export const readLegacyPlan = (
  sql: SqlClient,
  spotifyUserId: string,
): Effect.Effect<LegacyPlan, UpstreamError> =>
  sql<PlanRow>`
    SELECT
      COUNT(*) AS listens,
      COALESCE(SUM(t.duration_ms), 0) AS listeningMs
    FROM spotify_listens l
    INNER JOIN spotify_tracks t ON t.spotify_track_id = l.spotify_track_id
    WHERE l.spotify_user_id = ${spotifyUserId}
  `.pipe(
    Effect.mapError(databaseError("Failed to count the legacy history")),
    Effect.map((rows) => ({
      listens: rows[0]?.listens ?? 0,
      listeningMs: rows[0]?.listeningMs ?? 0,
    })),
  );

/**
 * One keyset page of a user's listens, oldest first.
 *
 * The order is `(played_at_ms, id)` and the cursor is the last row returned,
 * so a concurrent write cannot shift a boundary and a retried step reads the
 * same rows. The join never selects `raw_json`.
 */
export const readLegacyPage = (
  sql: SqlClient,
  spotifyUserId: string,
  options: PageOptions,
): Effect.Effect<LegacyPage, UpstreamError> => {
  const after = options.after;
  const cursorFilter =
    after === null
      ? sql``
      : sql`AND (
          l.played_at_ms > ${after.playedAtMs}
          OR (l.played_at_ms = ${after.playedAtMs} AND l.id > ${after.id})
        )`;

  return sql<ListenRow>`
    SELECT
      l.id AS id,
      l.played_at_ms AS playedAtMs,
      l.spotify_track_id AS spotifyTrackId,
      t.name AS name,
      t.album_name AS albumName,
      t.artist_names AS artistNames,
      t.duration_ms AS durationMs,
      t.external_url AS externalUrl,
      t.image_url AS imageUrl
    FROM spotify_listens l
    INNER JOIN spotify_tracks t ON t.spotify_track_id = l.spotify_track_id
    WHERE l.spotify_user_id = ${spotifyUserId}
      ${cursorFilter}
    ORDER BY l.played_at_ms ASC, l.id ASC
    LIMIT ${options.limit}
  `.pipe(
    Effect.mapError(databaseError("Failed to read the legacy history")),
    Effect.map((rows) => {
      const last = rows.at(-1);

      return {
        plays: rows.map(
          (row): HistoryPlay => ({
            track: {
              service: "spotify",
              id: row.spotifyTrackId,
              title: row.name,
              artists: splitArtistNames(row.artistNames),
              album: row.albumName,
              durationMs: row.durationMs,
              imageUrl: row.imageUrl,
              url: row.externalUrl,
            },
            // Legacy Spotify reports when the track finished; the UserStore
            // subtracts the duration for this source (ARCHITECTURE §4).
            playedAtMs: row.playedAtMs,
            precision: "exact",
            sourcePlayId: row.id,
          }),
        ),
        nextCursor:
          rows.length === options.limit && last !== undefined
            ? { playedAtMs: last.playedAtMs, id: last.id }
            : null,
      };
    }),
  );
};

/**
 * Creates the account, private profile and Spotify identity for one legacy
 * user, or returns the ones a previous run (or a sign-in) already made.
 *
 * Account creation is the one step that must agree with MIGRATION.md: the
 * account keeps the legacy creation date, `last_seen_at` comes from the
 * legacy `last_read_at`, and the identity keeps the sealed refresh token,
 * scopes, consent and sync cursor. An email is deliberately not copied: the
 * OAuth callback stores a fresh one on the next sign-in, and the migration
 * should not move personal data it does not need.
 */
export const importLegacyAccount = (
  sql: SqlClient,
  user: LegacyUser,
  refreshTokenEnc: string | null,
  now: number,
): Effect.Effect<LegacyImportResult, UpstreamError> =>
  Effect.gen(function* () {
    const existing = yield* sql<{ accountId: string }>`
      SELECT account_id AS accountId
      FROM identities
      WHERE service = 'spotify' AND external_user_id = ${user.spotifyUserId}
      LIMIT 1
    `.pipe(Effect.mapError(databaseError("Failed to read the legacy identity")));

    if (existing[0] !== undefined) {
      return { accountId: existing[0].accountId, created: false };
    }

    const accountId = ulid();
    const identityId = ulid();
    const hasToken = user.refreshToken !== null;
    const historySync = hasToken && user.enabled ? "on" : "off";
    const status = hasToken ? "active" : "reauth_required";
    const lastSeenAt = user.lastReadAt > 0 ? user.lastReadAt : now;

    yield* sql.batch([
      sql`
        INSERT INTO accounts
          (id, display_name, avatar_url, timezone, created_at, updated_at, last_seen_at, deleted_at)
        VALUES
          (${accountId}, ${user.displayName?.trim() || fallbackDisplayName}, NULL, 'UTC',
           ${user.createdAt}, ${now}, ${lastSeenAt}, NULL)
      `,
      // Private from the moment it exists, like every new sign-in (T11).
      sql`
        INSERT INTO profiles
          (account_id, username, is_public, show_totals, show_top_artists, show_top_tracks,
           show_avatar, period, summary_version, last_renamed_at, updated_at)
        VALUES
          (${accountId}, NULL, 0, 1, 1, 1, 0, '30d', NULL, NULL, ${now})
      `,
      sql`
        INSERT INTO identities
          (id, account_id, service, external_user_id, display_name, email, avatar_url, scopes,
           access_token_enc, access_expires_at, refresh_token_enc, status, history_sync,
           history_consented_at, sync_cursor, next_sync_after, last_sync_at, last_error,
           created_at, updated_at)
        VALUES
          (${identityId}, ${accountId}, 'spotify', ${user.spotifyUserId},
           ${user.displayName}, NULL, NULL, ${user.scopes ?? ""},
           NULL, NULL, ${refreshTokenEnc}, ${status}, ${historySync},
           ${user.consentedAt}, ${user.cursorMs === null ? null : String(user.cursorMs)},
           ${user.nextSyncAfter ?? 0}, ${user.lastSyncAt}, ${user.lastError},
           ${now}, ${now})
        ON CONFLICT (service, external_user_id) DO NOTHING
      `,
    ]).pipe(Effect.mapError(databaseError("Failed to import the legacy account")));

    const linked = yield* sql<{ accountId: string }>`
      SELECT account_id AS accountId
      FROM identities
      WHERE service = 'spotify' AND external_user_id = ${user.spotifyUserId}
      LIMIT 1
    `.pipe(Effect.mapError(databaseError("Failed to read the imported identity")));

    const owner = linked[0];

    if (owner === undefined) {
      return yield* new UpstreamError({
        service: "database",
        message: "Failed to import the legacy account: the identity vanished",
        status: null,
      });
    }

    if (owner.accountId !== accountId) {
      // A concurrent run linked the identity first. The account this call
      // created has nothing pointing at it, so removing it leaves no orphan.
      yield* sql`
        DELETE FROM accounts
        WHERE id = ${accountId}
          AND NOT EXISTS (SELECT 1 FROM identities WHERE account_id = ${accountId})
      `.pipe(Effect.mapError(databaseError("Failed to clean up the duplicate account")));

      return { accountId: owner.accountId, created: false };
    }

    return { accountId, created: true };
  });

export interface MigrationVerification {
  readonly legacyListens: number;
  readonly migratedPlays: number;
  readonly legacyListeningMs: number;
  readonly migratedListeningMs: number;
  readonly countsMatch: boolean;
  readonly listeningMsMatch: boolean;
  readonly passed: boolean;
}

/** MIGRATION.md's tolerance for the listening-time comparison. */
const listeningMsTolerance = 0.001;

/**
 * Compares the legacy history with what the UserStore now holds.
 *
 * The count must match exactly: plays from one source never dedupe against
 * each other, so every legacy row is a row in the store. Listening time allows
 * MIGRATION.md's 0.1%, because the store sums track durations the same way but
 * a track whose duration changed between legacy writes can round differently.
 */
export const verifyMigration = (input: {
  readonly plan: LegacyPlan;
  readonly migratedPlays: number;
  readonly migratedListeningMs: number;
}): MigrationVerification => {
  const tolerance = Math.max(1, input.plan.listeningMs * listeningMsTolerance);
  const listeningMsMatch =
    Math.abs(input.migratedListeningMs - input.plan.listeningMs) <= tolerance;
  const countsMatch = input.migratedPlays === input.plan.listens;

  return {
    legacyListens: input.plan.listens,
    migratedPlays: input.migratedPlays,
    legacyListeningMs: input.plan.listeningMs,
    migratedListeningMs: input.migratedListeningMs,
    countsMatch,
    listeningMsMatch,
    passed: countsMatch && listeningMsMatch,
  };
};
