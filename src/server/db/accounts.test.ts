import { Effect } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Accounts, type AccountsService } from "./accounts";
import { createTestDatabase, type TestDatabase } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withAccounts = <A, E>(
  program: (accounts: AccountsService) => Effect.Effect<A, E>,
) =>
  test.run((sql) =>
    Effect.gen(function* () {
      return yield* program(yield* Accounts);
    }).pipe(
      Effect.provide(Accounts.layer),
      Effect.provideService(SqlClient, sql),
    ),
  );

const accountCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM accounts")
      .get() as { count: number }
  ).count;

describe("Accounts", () => {
  it("creates an account with UTC and no avatar by default", async () => {
    const account = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    expect(account.displayName).toBe("Oscar");
    expect(account.timezone).toBe("UTC");
    expect(account.avatarUrl).toBeNull();
    expect(account.createdAt).toBe(1_000);
    expect(account.updatedAt).toBe(1_000);
    expect(account.lastSeenAt).toBe(1_000);
    expect(account.deletedAt).toBeNull();
    expect(account.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("keeps the avatar and timezone it is given", async () => {
    const account = await withAccounts((accounts) =>
      accounts.create(
        {
          displayName: "Oscar",
          avatarUrl: "https://example.test/avatar.png",
          timezone: "Europe/London",
        },
        1_000,
      ),
    );

    expect(account.avatarUrl).toBe("https://example.test/avatar.png");
    expect(account.timezone).toBe("Europe/London");
  });

  it("reads an account back and misses unknown ids", async () => {
    const created = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    const [found, missing] = await withAccounts((accounts) =>
      Effect.all([accounts.byId(created.id), accounts.byId("nope")]),
    );

    expect(found).toEqual(created);
    expect(missing).toBeNull();
  });

  it("updates display name, avatar and timezone", async () => {
    const created = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    const updated = await withAccounts((accounts) =>
      Effect.gen(function* () {
        yield* accounts.setDisplayName(created.id, "Oscar Beaumont", 2_000);
        yield* accounts.setAvatarUrl(created.id, null, 2_000);
        yield* accounts.setTimezone(created.id, "Pacific/Auckland", 2_000);

        return yield* accounts.byId(created.id);
      }),
    );

    expect(updated?.displayName).toBe("Oscar Beaumont");
    expect(updated?.avatarUrl).toBeNull();
    expect(updated?.timezone).toBe("Pacific/Auckland");
    expect(updated?.updatedAt).toBe(2_000);
  });

  it("reports unknown ids as not updated", async () => {
    const [renamed, cleared, moved] = await withAccounts((accounts) =>
      Effect.all([
        accounts.setDisplayName("nope", "Nobody", 2_000),
        accounts.setAvatarUrl("nope", null, 2_000),
        accounts.setTimezone("nope", "UTC", 2_000),
      ]),
    );

    expect([renamed, cleared, moved]).toEqual([false, false, false]);
  });

  it("touches last_seen_at at most once an hour", async () => {
    const created = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    const [immediately, later] = await withAccounts((accounts) =>
      Effect.gen(function* () {
        const immediately = yield* accounts.touchLastSeen(created.id, 1_500);
        const later = yield* accounts.touchLastSeen(created.id, 3_601_000);

        return [immediately, later] as const;
      }),
    );

    expect(immediately).toBe(false);
    expect(later).toBe(true);

    const touched = await withAccounts((accounts) => accounts.byId(created.id));

    expect(touched?.lastSeenAt).toBe(3_601_000);
  });

  it("soft deletes once and hides the account from reads", async () => {
    const created = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    const [first, second] = await withAccounts((accounts) =>
      Effect.gen(function* () {
        const first = yield* accounts.softDelete(created.id, 5_000);
        const second = yield* accounts.softDelete(created.id, 6_000);

        return [first, second] as const;
      }),
    );

    const found = await withAccounts((accounts) => accounts.byId(created.id));

    const row = test.database
      .prepare("SELECT deleted_at AS deletedAt FROM accounts WHERE id = ?")
      .get(created.id) as { deletedAt: number };

    expect([first, second]).toEqual([true, false]);
    expect(found).toBeNull();
    expect(row.deletedAt).toBe(5_000);
    expect(accountCount()).toBe(1);
  });

  it("hard deletes and cascades to rows that reference the account", async () => {
    const created = await withAccounts((accounts) =>
      accounts.create({ displayName: "Oscar" }, 1_000),
    );

    test.database
      .prepare(
        "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at) VALUES ('session', ?, 0, 0, 0)",
      )
      .run(created.id);

    const removed = await withAccounts((accounts) =>
      accounts.remove(created.id),
    );

    const sessions = test.database
      .prepare("SELECT COUNT(*) AS count FROM sessions")
      .get() as { count: number };

    expect(removed).toBe(true);
    expect(accountCount()).toBe(0);
    expect(sessions.count).toBe(0);
  });
});
