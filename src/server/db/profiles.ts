import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { UpstreamError } from "~/api";

import { isServiceId, type ServiceId } from "../services/model";
import { databaseError } from "./error";
import type { Username, UsernameStatus } from "./usernames";

/**
 * Profiles: what a user chooses to publish (ARCHITECTURE §11).
 *
 * The row exists from the moment the account does, private and hiding
 * everything but the totals, so becoming public is one toggle rather than a
 * state machine.
 */
export type ProfilePeriod = "30d" | "6m" | "1y" | "all";

const isProfilePeriod = (value: unknown): value is ProfilePeriod =>
  value === "30d" || value === "6m" || value === "1y" || value === "all";

/**
 * Reads the JSON column into periods, dropping anything a hand edit or an
 * older build could have left there. A row with nothing usable falls back to
 * its single `period`, so a profile always publishes at least one.
 */
export const parseProfilePeriods = (
  value: string,
  fallback: ProfilePeriod,
): readonly ProfilePeriod[] => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    return [fallback];
  }

  if (!Array.isArray(parsed)) return [fallback];

  const periods = parsed.filter(isProfilePeriod);

  return periods.length === 0 ? [fallback] : [...new Set(periods)];
};

export interface Profile {
  readonly accountId: string;
  /** The current active name; `usernames` owns its uniqueness. */
  readonly username: string | null;
  readonly isPublic: boolean;
  readonly showTotals: boolean;
  readonly showTopArtists: boolean;
  readonly showTopTracks: boolean;
  /**
   * Which connected service supplies the public avatar. Null is the generated
   * initials, so a profile always has an avatar to show.
   */
  readonly avatarService: ServiceId | null;
  /** The default (first enabled) period, used by share cards. */
  readonly period: ProfilePeriod;
  /** Every period the public page publishes, in display order. */
  readonly periods: readonly ProfilePeriod[];
  /** Occasional product updates and listening recaps, on unless turned off. */
  readonly marketingEmails: boolean;
  /** The address to contact, or null when none is chosen. */
  readonly contactEmail: string | null;
  /** True only when a linked identity proved the same address. */
  readonly contactEmailVerified: boolean;
  /** Hash of the last rendered public summary; busts the OG cache. */
  readonly summaryVersion: string | null;
  readonly lastRenamedAt: number | null;
  readonly updatedAt: number;
}

export interface ProfileSettings {
  readonly isPublic?: boolean;
  readonly showTotals?: boolean;
  readonly showTopArtists?: boolean;
  readonly showTopTracks?: boolean;
  /** Null clears the choice and falls back to the generated initials. */
  readonly avatarService?: ServiceId | null;
  readonly period?: ProfilePeriod;
  readonly periods?: readonly ProfilePeriod[];
  readonly marketingEmails?: boolean;
  readonly contactEmail?: string | null;
  /** Written by the server from the linked identities, never by a client. */
  readonly contactEmailVerified?: boolean;
}

/** One entry in the public sitemap: only a published, active name. */
export interface PublicProfileEntry {
  readonly username: string;
  readonly updatedAt: number;
}

export interface PublicProfileAccount {
  readonly id: string;
  readonly displayName: string;
  /** The selected identity's picture; null renders generated initials. */
  readonly avatarUrl: string | null;
}

export interface PublicProfile {
  readonly profile: Profile;
  readonly account: PublicProfileAccount;
  readonly username: Username;
}

interface ProfileRow {
  accountId: string;
  username: string | null;
  isPublic: number;
  showTotals: number;
  showTopArtists: number;
  showTopTracks: number;
  avatarService: string | null;
  period: string;
  periods: string;
  marketingEmails: number;
  contactEmail: string | null;
  contactEmailVerified: number;
  summaryVersion: string | null;
  lastRenamedAt: number | null;
  updatedAt: number;
}

interface PublicProfileRow extends Omit<ProfileRow, "username"> {
  profileUsername: string | null;
  displayName: string;
  avatarUrl: string | null;
  name: string;
  status: string;
  redirectTo: string | null;
  holdUntil: number | null;
  usernameCreatedAt: number;
}

const toProfile = (row: ProfileRow): Profile => ({
  accountId: row.accountId,
  username: row.username,
  isPublic: row.isPublic === 1,
  showTotals: row.showTotals === 1,
  showTopArtists: row.showTopArtists === 1,
  showTopTracks: row.showTopTracks === 1,
  // The column stores the shared service id as text; an unknown value (a
  // hand edit, or a service this build dropped) renders initials, not a link.
  avatarService: isServiceId(row.avatarService) ? row.avatarService : null,
  period: row.period as ProfilePeriod,
  periods: parseProfilePeriods(row.periods, row.period as ProfilePeriod),
  marketingEmails: row.marketingEmails === 1,
  contactEmail: row.contactEmail,
  contactEmailVerified: row.contactEmailVerified === 1,
  summaryVersion: row.summaryVersion,
  lastRenamedAt: row.lastRenamedAt,
  updatedAt: row.updatedAt,
});

const profileColumns = `
  account_id AS accountId,
  username,
  is_public AS isPublic,
  show_totals AS showTotals,
  show_top_artists AS showTopArtists,
  show_top_tracks AS showTopTracks,
  avatar_service AS avatarService,
  period,
  periods,
  marketing_emails AS marketingEmails,
  contact_email AS contactEmail,
  contact_email_verified AS contactEmailVerified,
  summary_version AS summaryVersion,
  last_renamed_at AS lastRenamedAt,
  updated_at AS updatedAt
`;

/** SQLite stores booleans as integers; `null` is how `update` means "leave it". */
const flag = (value: boolean | undefined) =>
  value === undefined ? null : Number(value);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const byAccount = (accountId: string) =>
    sql<ProfileRow>`
      SELECT ${sql.literal(profileColumns)}
      FROM profiles
      WHERE account_id = ${accountId}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the profile")),
      Effect.map((rows): Profile | null => {
        const row = rows[0];

        return row ? toProfile(row) : null;
      }),
    );

  /** Idempotent: account creation and a retried sign-in both call it. */
  const ensure = (accountId: string, now: number) =>
    Effect.gen(function* () {
      const inserted = yield* sql<ProfileRow>`
        INSERT INTO profiles
          (account_id, username, is_public, show_totals, show_top_artists, show_top_tracks,
           period, periods, marketing_emails, summary_version, last_renamed_at, updated_at)
        VALUES (${accountId}, NULL, 0, 1, 1, 1, '30d', '["30d"]', 1, NULL, NULL, ${now})
        ON CONFLICT (account_id) DO NOTHING
        RETURNING ${sql.literal(profileColumns)}
      `.pipe(Effect.mapError(databaseError("Failed to create the profile")));

      const created = inserted[0];

      if (created) return toProfile(created);

      const existing = yield* byAccount(accountId);

      if (!existing) {
        return yield* new UpstreamError({
          service: "database",
          message: "Failed to create the profile: it vanished after the conflict",
          status: null,
        });
      }

      return existing;
    });

  /**
   * The public page's one read: the profile, the display fields it may show
   * and the name row the redirect and privacy rules are checked against.
   */
  const byUsername = (name: string) =>
    sql<PublicProfileRow>`
      SELECT
        p.account_id AS accountId,
        p.username AS profileUsername,
        p.is_public AS isPublic,
        p.show_totals AS showTotals,
        p.show_top_artists AS showTopArtists,
        p.show_top_tracks AS showTopTracks,
        p.avatar_service AS avatarService,
        p.period AS period,
        p.periods AS periods,
        p.marketing_emails AS marketingEmails,
        p.contact_email AS contactEmail,
        p.contact_email_verified AS contactEmailVerified,
        p.summary_version AS summaryVersion,
        p.last_renamed_at AS lastRenamedAt,
        p.updated_at AS updatedAt,
        a.display_name AS displayName,
        -- The public avatar belongs to the selected connection, not the
        -- sign-in provider: null means the page draws generated initials.
        (select i.avatar_url from identities i
          where i.account_id = p.account_id
            and i.service = p.avatar_service
            and i.avatar_url is not null
          order by i.created_at asc, i.id asc
          limit 1) AS avatarUrl,
        u.name AS name,
        u.status AS status,
        u.redirect_to AS redirectTo,
        u.hold_until AS holdUntil,
        u.created_at AS usernameCreatedAt
      FROM usernames u
      INNER JOIN profiles p ON p.account_id = u.account_id
      INNER JOIN accounts a ON a.id = u.account_id
      WHERE u.name = ${name} AND a.deleted_at IS NULL
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the public profile")),
      Effect.map((rows): PublicProfile | null => {
        const row = rows[0];

        if (!row) return null;

        return {
          profile: toProfile({ ...row, username: row.profileUsername }),
          account: {
            id: row.accountId,
            displayName: row.displayName,
            avatarUrl: row.avatarUrl,
          },
          username: {
            name: row.name,
            accountId: row.accountId,
            status: row.status as UsernameStatus,
            redirectTo: row.redirectTo,
            holdUntil: row.holdUntil,
            createdAt: row.usernameCreatedAt,
          },
        };
      }),
    );

  const update = (accountId: string, settings: ProfileSettings, now: number) => {
    const contactEmailSet = settings.contactEmail !== undefined;
    // `periods` is authoritative when present; a legacy caller sending only
    // `period` publishes that one period. Either way the first entry is the
    // default `period`, so the two columns cannot disagree.
    const enabled =
      settings.periods !== undefined
        ? settings.periods
        : settings.period !== undefined
          ? [settings.period]
          : null;
    const nextPeriod =
      enabled !== null && enabled.length > 0 ? (enabled[0] ?? null) : null;
    const periodsJson = enabled === null ? null : JSON.stringify(enabled);

    return sql<ProfileRow>`
      UPDATE profiles
      SET
        -- Any settings change can change what the public card shows, so the
        -- cached OG version must be recomputed on the next page render.
        summary_version = NULL,
        is_public = COALESCE(${flag(settings.isPublic)}, is_public),
        show_totals = COALESCE(${flag(settings.showTotals)}, show_totals),
        show_top_artists = COALESCE(${flag(settings.showTopArtists)}, show_top_artists),
        show_top_tracks = COALESCE(${flag(settings.showTopTracks)}, show_top_tracks),
        -- Not COALESCE: null is the explicit "draw initials" choice, so it
        -- must clear the column rather than keeping the previous service.
        avatar_service = CASE WHEN ${settings.avatarService !== undefined ? 1 : 0} = 1
          THEN ${settings.avatarService ?? null} ELSE avatar_service END,
        period = COALESCE(${nextPeriod}, period),
        periods = COALESCE(${periodsJson}, periods),
        marketing_emails = COALESCE(${flag(settings.marketingEmails)}, marketing_emails),
        contact_email = CASE WHEN ${contactEmailSet ? 1 : 0} = 1
          THEN ${settings.contactEmail ?? null} ELSE contact_email END,
        contact_email_verified = CASE WHEN ${contactEmailSet ? 1 : 0} = 1
          THEN ${flag(settings.contactEmailVerified ?? false)}
          ELSE COALESCE(${flag(settings.contactEmailVerified)}, contact_email_verified) END,
        updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING ${sql.literal(profileColumns)}
    `.pipe(
      Effect.mapError(databaseError("Failed to update the profile")),
      Effect.map((rows): Profile | null => {
        const row = rows[0];

        return row ? toProfile(row) : null;
      }),
    );
  };

  /**
   * Mirrors the chosen public avatar onto the account row, which the top bar
   * draws. Null clears it back to the generated initials.
   */
  const mirrorAvatarToAccount = (
    accountId: string,
    service: ServiceId | null,
    now: number,
  ) =>
    sql<{ id: string }>`
      UPDATE accounts
      SET
        avatar_url = (
          SELECT i.avatar_url
          FROM identities i
          WHERE i.account_id = accounts.id
            AND i.service = ${service}
            AND i.avatar_url IS NOT NULL
          ORDER BY i.created_at ASC, i.id ASC
          LIMIT 1
        ),
        updated_at = ${now}
      WHERE id = ${accountId}
      RETURNING id
    `.pipe(
      Effect.mapError(databaseError("Failed to mirror the avatar")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Fills a missing contact address from a linked provider, never replacing
   * one the user chose. Account creation, sign-in and linking all call it, so
   * the call that first sees an address wins and a retry changes nothing.
   */
  const setContactEmailIfEmpty = (
    accountId: string,
    email: string,
    verified: boolean,
    now: number,
  ): Effect.Effect<boolean, UpstreamError> => {
    const address = email.trim();

    if (address === "") return Effect.succeed(false);

    return sql<{ accountId: string }>`
      UPDATE profiles
      SET
        contact_email = ${address},
        contact_email_verified = ${flag(verified)},
        updated_at = ${now}
      WHERE account_id = ${accountId}
        AND (contact_email IS NULL OR trim(contact_email) = '')
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to default the contact email")),
      Effect.map((rows) => rows.length > 0),
    );
  };

  /**
   * Chooses the connected service that supplies the public avatar, or clears
   * it (null) back to the generated initials. Sign-in sets it once when the
   * account is created; Settings goes through `update` instead.
   */
  const setAvatarService = (
    accountId: string,
    service: ServiceId | null,
    now: number,
  ) =>
    sql<{ accountId: string }>`
      UPDATE profiles
      SET
        avatar_service = ${service},
        -- The avatar is part of the public card, so the cached OG version
        -- must be recomputed rather than reused.
        summary_version = NULL,
        updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to set the profile's avatar service")),
      Effect.map((rows) => rows.length > 0),
    );

  const setUsername = (accountId: string, username: string | null, now: number) =>
    sql<{ accountId: string }>`
      UPDATE profiles
      SET
        username = ${username},
        -- An active name is what makes a page public; keeping the legacy
        -- column in step means an older reader agrees with resolvePublic.
        is_public = ${username === null ? 0 : 1},
        updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to update the profile's username")),
      Effect.map((rows) => rows.length > 0),
    );

  /** A rename also starts the weekly cooldown the API enforces. */
  const markRenamed = (accountId: string, username: string, now: number) =>
    sql<{ accountId: string }>`
      UPDATE profiles
      SET
        username = ${username},
        is_public = 1,
        last_renamed_at = ${now},
        updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to record the rename")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Removes a profile whose account is being merged away (T22). The account
   * cascade would delete it too; the merge does it first so there is no moment
   * where the account row is gone but its public settings are not.
   */
  const remove = (accountId: string) =>
    sql<{ accountId: string }>`
      DELETE FROM profiles WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to remove the profile")),
      Effect.map((rows) => rows.length > 0),
    );

  /**
   * Every published profile, for `/sitemap.xml`.
   *
   * The query is deliberately narrow: an active name on a live account. The
   * active name is what publishes a profile now; a held or redirecting name
   * never appears, so the sitemap cannot advertise a 404. The cap keeps one
   * request bounded even if the site grows past what a single sitemap holds.
   */
  const listPublic = (limit: number) =>
    sql<{ username: string; updatedAt: number }>`
      SELECT u.name AS username, p.updated_at AS updatedAt
      FROM usernames u
      INNER JOIN profiles p ON p.account_id = u.account_id
      INNER JOIN accounts a ON a.id = u.account_id
      WHERE u.status = 'active' AND a.deleted_at IS NULL
      ORDER BY p.updated_at DESC
      LIMIT ${limit}
    `.pipe(
      Effect.mapError(databaseError("Failed to list the public profiles")),
      Effect.map((rows): readonly PublicProfileEntry[] => rows),
    );

  /**
   * Forgets the cached public summary. Clearing history empties what the card
   * shows, so the next public render must not reuse the old hash.
   */
  const clearSummaryVersion = (accountId: string, now: number) =>
    sql<{ accountId: string }>`
      UPDATE profiles
      SET summary_version = NULL, updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to clear the summary version")),
      Effect.map((rows) => rows.length > 0),
    );

  const setSummaryVersion = (
    accountId: string,
    summaryVersion: string,
    now: number,
  ) =>
    sql<{ accountId: string }>`
      UPDATE profiles
      SET summary_version = ${summaryVersion}, updated_at = ${now}
      WHERE account_id = ${accountId}
      RETURNING account_id AS accountId
    `.pipe(
      Effect.mapError(databaseError("Failed to record the summary version")),
      Effect.map((rows) => rows.length > 0),
    );

  return {
    ensure,
    byAccount,
    byUsername,
    listPublic,
    update,
    mirrorAvatarToAccount,
    remove,
    setContactEmailIfEmpty,
    setAvatarService,
    setUsername,
    markRenamed,
    setSummaryVersion,
    clearSummaryVersion,
  };
});

export interface ProfilesService {
  readonly ensure: (
    accountId: string,
    now: number,
  ) => Effect.Effect<Profile, UpstreamError>;
  readonly byAccount: (
    accountId: string,
  ) => Effect.Effect<Profile | null, UpstreamError>;
  readonly byUsername: (
    name: string,
  ) => Effect.Effect<PublicProfile | null, UpstreamError>;
  /** Every publishable profile, newest first, for `/sitemap.xml`. */
  readonly listPublic: (
    limit: number,
  ) => Effect.Effect<readonly PublicProfileEntry[], UpstreamError>;
  readonly update: (
    accountId: string,
    settings: ProfileSettings,
    now: number,
  ) => Effect.Effect<Profile | null, UpstreamError>;
  /** Mirrors the chosen public avatar onto the account row the header draws. */
  readonly mirrorAvatarToAccount: (
    accountId: string,
    service: ServiceId | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly remove: (
    accountId: string,
  ) => Effect.Effect<boolean, UpstreamError>;
  /** Fills an empty contact address; an existing choice is left alone. */
  readonly setContactEmailIfEmpty: (
    accountId: string,
    email: string,
    verified: boolean,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  /** Sets or clears (null) the connection whose avatar the public page shows. */
  readonly setAvatarService: (
    accountId: string,
    service: ServiceId | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setUsername: (
    accountId: string,
    username: string | null,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly markRenamed: (
    accountId: string,
    username: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly setSummaryVersion: (
    accountId: string,
    summaryVersion: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
  readonly clearSummaryVersion: (
    accountId: string,
    now: number,
  ) => Effect.Effect<boolean, UpstreamError>;
}

export class Profiles extends Context.Service<Profiles, ProfilesService>()(
  "spotistats/db/Profiles",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
