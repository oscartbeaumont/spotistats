import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

/**
 * Migrations are applied one at a time so the default-contact-email backfill
 * can be tested against rows that existed before it ran.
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
      "INSERT INTO profiles (account_id, updated_at) VALUES (?, 0)",
    )
    .run(id);
};

let identitySequence = 0;

const insertIdentity = (
  database: DatabaseSync,
  accountId: string,
  service: string,
  email: string | null,
  options: { verified?: boolean; createdAt?: number } = {},
) => {
  identitySequence += 1;
  database
    .prepare(
      "INSERT INTO identities (id, account_id, service, external_user_id, email, email_verified, scopes, history_sync, next_sync_after, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', 'off', 0, ?, ?)",
    )
    .run(
      `identity-${identitySequence}`,
      accountId,
      service,
      `${service}-${identitySequence}`,
      email,
      options.verified === true ? 1 : 0,
      options.createdAt ?? 0,
      options.createdAt ?? 0,
    );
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

describe("0009_default_contact_email", () => {
  it("backfills the chosen provider address and its verification", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "lastfm", "ada@last.fm");
    insertIdentity(database, "account-1", "apple-music", "ada@apple.test", {
      verified: true,
    });
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test", {
      verified: true,
    });

    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "ada@spotify.test",
      contactEmailVerified: 1,
    });

    database.close();
  });

  it("falls back through Apple and YouTube to any other provider", () => {
    const database = createDatabase();

    insertAccount(database, "apple");
    insertIdentity(database, "apple", "soundcloud", "ada@soundcloud.test");
    insertIdentity(database, "apple", "apple-music", "ada@apple.test");

    insertAccount(database, "youtube");
    insertIdentity(database, "youtube", "lastfm", "ada@last.fm");
    insertIdentity(database, "youtube", "youtube-music", "ada@google.test");

    insertAccount(database, "other");
    insertIdentity(database, "other", "soundcloud", "ada@soundcloud.test");

    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "apple").contactEmail).toBe(
      "ada@apple.test",
    );
    expect(contactEmail(database, "youtube").contactEmail).toBe(
      "ada@google.test",
    );
    expect(contactEmail(database, "other").contactEmail).toBe(
      "ada@soundcloud.test",
    );
    expect(contactEmail(database, "other").contactEmailVerified).toBe(0);

    database.close();
  });

  it("trims the address and skips empty provider emails", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "spotify", "   ");
    insertIdentity(database, "account-1", "apple-music", "  ada@apple.test  ");

    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "ada@apple.test",
      contactEmailVerified: 0,
    });

    database.close();
  });

  it("keeps an existing choice and recomputes its verification", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    database
      .prepare(
        "UPDATE profiles SET contact_email = 'chosen@example.test', contact_email_verified = 1 WHERE account_id = 'account-1'",
      )
      .run();
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test", {
      verified: true,
    });

    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: "chosen@example.test",
      contactEmailVerified: 0,
    });

    database.close();
  });

  it("leaves an account without an email address alone", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "lastfm", null);

    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "account-1")).toEqual({
      contactEmail: null,
      contactEmailVerified: 0,
    });

    database.close();
  });

  it("is idempotent", () => {
    const database = createDatabase();

    insertAccount(database, "account-1");
    insertIdentity(database, "account-1", "spotify", "ada@spotify.test");

    database.exec(migration("0009_default_contact_email.sql"));
    database.exec(migration("0009_default_contact_email.sql"));

    expect(contactEmail(database, "account-1").contactEmail).toBe(
      "ada@spotify.test",
    );

    database.close();
  });
});
