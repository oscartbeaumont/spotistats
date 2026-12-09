import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

/**
 * Migrations are applied one at a time so the Spotify verification backfill can
 * be tested against rows that existed before it ran.
 */
const migration = (name: string): string =>
  readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8");

const before = [
  "0001_spotify_tracking.sql",
  "0002_colossal_selene.sql",
  "0003_accounts.sql",
  "0004_usernames_active_unique.sql",
  "0005_legacy_migrations.sql",
  "0006_drop_legacy.sql",
  "0007_marketing_emails.sql",
  "0008_contact_email.sql",
  "0009_default_contact_email.sql",
] as const;

const createDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");

  for (const name of before) database.exec(migration(name));

  return database;
};

const insertAccount = (database: DatabaseSync, id: string) => {
  database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, 'Ada', 'UTC', 0, 0, 0)",
    )
    .run(id);
  database
    .prepare(
      "INSERT INTO profiles (account_id, contact_email, contact_email_verified, updated_at) VALUES (?, NULL, 0, 0)",
    )
    .run(id);
};

let identitySequence = 0;

const insertIdentity = (
  database: DatabaseSync,
  accountId: string,
  service: string,
  email: string | null,
  options: { verified?: boolean } = {},
) => {
  identitySequence += 1;
  database
    .prepare(
      "INSERT INTO identities (id, account_id, service, external_user_id, email, email_verified, scopes, history_sync, next_sync_after, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', 'off', 0, 0, 0)",
    )
    .run(
      `identity-${identitySequence}`,
      accountId,
      service,
      `${service}-${identitySequence}`,
      email,
      options.verified === true ? 1 : 0,
    );
};

const setContactEmail = (
  database: DatabaseSync,
  accountId: string,
  email: string,
  verified = 0,
) => {
  database
    .prepare(
      "UPDATE profiles SET contact_email = ?, contact_email_verified = ? WHERE account_id = ?",
    )
    .run(email, verified, accountId);
};

const contactEmail = (database: DatabaseSync, accountId: string) =>
  database
    .prepare(
      "SELECT contact_email AS contactEmail, contact_email_verified AS contactEmailVerified FROM profiles WHERE account_id = ?",
    )
    .get(accountId) as {
    contactEmail: string | null;
    contactEmailVerified: number;
  };

const identityVerified = (database: DatabaseSync, email: string) =>
  (
    database
      .prepare("SELECT email_verified AS verified FROM identities WHERE email = ?")
      .get(email) as { verified: number } | undefined
  )?.verified;

describe("0010_spotify_email_verified", () => {
  it("verifies every Spotify identity with an address", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test");
    insertIdentity(database, "account-1", "spotify", "  spaced@spotify.test  ");
    insertIdentity(database, "account-1", "spotify", null);
    insertIdentity(database, "account-1", "spotify", "   ");
    insertIdentity(database, "account-1", "soundcloud", "ada@soundcloud.test");

    database.exec(migration("0010_spotify_email_verified.sql"));

    expect(identityVerified(database, "ada@spotify.test")).toBe(1);
    expect(identityVerified(database, "  spaced@spotify.test  ")).toBe(1);
    expect(identityVerified(database, "ada@soundcloud.test")).toBe(0);

    const blanks = database
      .prepare(
        "SELECT email_verified AS verified FROM identities WHERE service = 'spotify' AND (email IS NULL OR trim(email) = '')",
      )
      .all() as Array<{ verified: number }>;

    expect(blanks).toHaveLength(2);
    expect(blanks.every((row) => row.verified === 0)).toBe(true);

    database.close();
  });

  it("verifies a matching contact address without changing it", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "spotify", "  Ada@Spotify.test ");

    database.exec(migration("0010_spotify_email_verified.sql"));

    setContactEmail(database, "account-1", "ada@spotify.test");
    database.exec(migration("0010_spotify_email_verified.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "ada@spotify.test",
      contactEmailVerified: 1,
    });

    database.close();
  });

  it("recomputes an address chosen before the migration", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    setContactEmail(database, "account-1", "  Ada@Spotify.test  ");
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test");

    database.exec(migration("0010_spotify_email_verified.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "  Ada@Spotify.test  ",
      contactEmailVerified: 1,
    });

    database.close();
  });

  it("leaves a contact address from another provider unverified", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    setContactEmail(database, "account-1", "ada@soundcloud.test");
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test");
    insertIdentity(database, "account-1", "soundcloud", "ada@soundcloud.test");

    database.exec(migration("0010_spotify_email_verified.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "ada@soundcloud.test",
      contactEmailVerified: 0,
    });

    database.close();
  });

  it("is idempotent and safe on an empty database", () => {
    const empty = createDatabase();

    empty.exec(migration("0010_spotify_email_verified.sql"));
    empty.exec(migration("0010_spotify_email_verified.sql"));

    expect(
      (
        empty.prepare("SELECT COUNT(*) AS count FROM profiles").get() as {
          count: number;
        }
      ).count,
    ).toBe(0);

    empty.close();

    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test");

    database.exec(migration("0010_spotify_email_verified.sql"));
    database.exec(migration("0010_spotify_email_verified.sql"));

    expect(identityVerified(database, "ada@spotify.test")).toBe(1);

    database.close();
  });
});
