import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";
import { Usernames, type UsernamesService } from "./usernames";

let test: TestDatabase;

const day = 24 * 3_600_000;

beforeEach(() => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'UTC', 0, 0, 0), ('account-2', 'Someone', 'UTC', 0, 0, 0)",
    )
    .run();
});

afterEach(() => test.close());

const withUsernames = withService(Usernames, Usernames.layer);

const run = <A, E>(program: (usernames: UsernamesService) => Effect.Effect<A, E>) =>
  withUsernames(test, program);

const createdAt = (name: string) =>
  (
    test.database
      .prepare("SELECT created_at AS createdAt FROM usernames WHERE name = ?")
      .get(name) as { createdAt: number } | undefined
  )?.createdAt;

const usernameCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM usernames")
      .get() as { count: number }
  ).count;

describe("Usernames", () => {
  it("allows one active name per account, enforced by the schema", async () => {
    const index = test.database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_usernames_active_account'",
      )
      .get() as { sql: string } | undefined;

    expect(index?.sql).toContain("where status = 'active'");

    await run((usernames) => usernames.claim("oscar", "account-1", 0));

    // The guard makes a second claim a no-op rather than the constraint
    // turning it into a database error the caller cannot classify.
    const second = await run((usernames) =>
      usernames.claim("oscar-b", "account-1", 1_000),
    );

    expect(second).toBeNull();
    expect(await run((usernames) => usernames.byAccount("account-1"))).toMatchObject(
      { name: "oscar", status: "active" },
    );
    expect(usernameCount()).toBe(1);
  });

  it("claims a free name", async () => {
    const claimed = await run((usernames) =>
      usernames.claim("oscar", "account-1", 1_000),
    );

    expect(claimed).toEqual({
      name: "oscar",
      accountId: "account-1",
      status: "active",
      redirectTo: null,
      holdUntil: null,
      createdAt: 1_000,
    });
  });

  it("refuses a name another account holds", async () => {
    await run((usernames) => usernames.claim("oscar", "account-1", 1_000));

    const claimed = await run((usernames) =>
      usernames.claim("oscar", "account-2", 2_000),
    );

    const stored = await run((usernames) => usernames.byName("oscar"));

    expect(claimed).toBeNull();
    expect(stored?.accountId).toBe("account-1");
    expect(stored?.createdAt).toBe(1_000);
    expect(usernameCount()).toBe(1);
  });

  it("treats claiming your own name as a no-op", async () => {
    await run((usernames) => usernames.claim("oscar", "account-1", 1_000));

    const claimed = await run((usernames) =>
      usernames.claim("oscar", "account-1", 5_000),
    );

    expect(claimed?.createdAt).toBe(1_000);
    expect(claimed?.accountId).toBe("account-1");
    expect(usernameCount()).toBe(1);
  });

  it("holds a released name until its hold expires", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("oscar", "account-1", 0);
        yield* usernames.release("oscar", day);
      }),
    );

    const [tooSoon, available] = await run((usernames) =>
      Effect.gen(function* () {
        const tooSoon = yield* usernames.claim("oscar", "account-2", day - 1);
        const available = yield* usernames.isAvailable("oscar", day - 1);

        return [tooSoon, available] as const;
      }),
    );

    expect(tooSoon).toBeNull();
    expect(available).toBe(false);

    const claimed = await run((usernames) =>
      usernames.claim("oscar", "account-2", day),
    );

    expect(claimed?.accountId).toBe("account-2");
    expect(claimed?.status).toBe("active");
    expect(claimed?.holdUntil).toBeNull();
    expect(usernameCount()).toBe(1);
  });

  it("reports availability for free, taken and redirecting names", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("taken", "account-2", 0);
        yield* usernames.claim("old", "account-1", 0);
        yield* usernames.rename("account-1", "new", 0, day);
      }),
    );

    const [free, taken, redirecting, expiredRedirect] = await run((usernames) =>
      Effect.all([
        usernames.isAvailable("free", 0),
        usernames.isAvailable("taken", 0),
        usernames.isAvailable("old", 0),
        usernames.isAvailable("old", day),
      ]),
    );

    expect([free, taken, redirecting, expiredRedirect]).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  it("renames by turning the old name into a redirect", async () => {
    await run((usernames) => usernames.claim("oscar", "account-1", 0));

    const renamed = await run((usernames) =>
      usernames.rename("account-1", "oscar-b", 1_000, day),
    );

    const [current, previous] = await run((usernames) =>
      Effect.all([
        usernames.byAccount("account-1"),
        usernames.byName("oscar"),
      ]),
    );

    expect(renamed).toMatchObject({
      _tag: "renamed",
      from: { name: "oscar" },
      to: { name: "oscar-b" },
    });
    expect(current?.name).toBe("oscar-b");
    expect(current?.status).toBe("active");
    expect(previous?.status).toBe("redirect");
    expect(previous?.redirectTo).toBe("oscar-b");
    expect(previous?.holdUntil).toBe(day);
    expect(previous?.accountId).toBe("account-1");
  });

  it("answers taken when another account holds the name", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("oscar", "account-1", 0);
        yield* usernames.claim("taken", "account-2", 0);
      }),
    );

    const renamed = await run((usernames) =>
      usernames.rename("account-1", "taken", 1_000, day),
    );

    const [current, previous, target] = await run((usernames) =>
      Effect.all([
        usernames.byAccount("account-1"),
        usernames.byName("oscar"),
        usernames.byName("taken"),
      ]),
    );

    expect(renamed).toEqual({ _tag: "taken" });
    expect(current?.name).toBe("oscar");
    expect(current?.status).toBe("active");
    expect(previous?.status).toBe("active");
    expect(previous?.redirectTo).toBeNull();
    expect(target?.accountId).toBe("account-2");
    expect(target?.createdAt).toBe(0);
  });

  it("answers taken when a raced rename already claimed a new name", async () => {
    // Two renames of one account read the same old name and both try to claim
    // a different new one. The loser reaches the database after the winner
    // committed: its redirect matches nothing and the account already has an
    // active name. The partial index makes that split state impossible to seed
    // normally, so it is dropped for the seed; in production the claim guard is
    // what prevents the second insert and the 500 the index would raise.
    test.database.exec("DROP INDEX idx_usernames_active_account");
    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at) VALUES ('oscar', 'account-1', 'active', NULL, NULL, 0), ('new-name', 'account-1', 'active', NULL, NULL, 1)",
      )
      .run();

    const renamed = await run((usernames) =>
      usernames.rename("account-1", "another", 2_000, day),
    );

    expect(renamed).toEqual({ _tag: "taken" });
    expect(usernameCount()).toBe(2);
    expect(await run((usernames) => usernames.byName("another"))).toBeNull();
  });
  it("answers taken for a held name that has not been freed yet", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("oscar", "account-1", 0);
        yield* usernames.claim("held", "account-2", 0);
        yield* usernames.release("held", day);
      }),
    );

    const renamed = await run((usernames) =>
      usernames.rename("account-1", "held", day - 1, 2 * day),
    );

    const [current, held] = await run((usernames) =>
      Effect.all([
        usernames.byAccount("account-1"),
        usernames.byName("held"),
      ]),
    );

    expect(renamed).toEqual({ _tag: "taken" });
    expect(current?.name).toBe("oscar");
    expect(held?.status).toBe("held");
    expect(held?.accountId).toBeNull();
  });

  it("reuses an expired redirect before the nightly sweep has run", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("old", "account-2", 0);
        yield* usernames.rename("account-2", "new", 0, day);
        yield* usernames.claim("oscar", "account-1", 0);
      }),
    );

    const available = await run((usernames) =>
      usernames.isAvailable("old", day),
    );
    const renamed = await run((usernames) =>
      usernames.rename("account-1", "old", day, 2 * day),
    );

    const [current, previous, reused] = await run((usernames) =>
      Effect.all([
        usernames.byAccount("account-1"),
        usernames.byName("oscar"),
        usernames.byName("old"),
      ]),
    );

    expect(available).toBe(true);
    expect(renamed).toMatchObject({ _tag: "renamed", to: { name: "old" } });
    expect(current?.name).toBe("old");
    expect(current?.accountId).toBe("account-1");
    expect(current?.status).toBe("active");
    expect(previous?.status).toBe("redirect");
    expect(previous?.redirectTo).toBe("old");
    expect(reused?.accountId).toBe("account-1");
    expect(reused?.holdUntil).toBeNull();
    expect(usernameCount()).toBe(3);
  });

  it("treats a name with no recorded hold as expired", async () => {
    // A row from before a hold was recorded must not be stuck forever: the
    // sweep, the availability check and the claim all read "no hold" as over.
    test.database
      .prepare(
        "INSERT INTO usernames (name, account_id, status, redirect_to, hold_until, created_at) VALUES ('old', 'account-2', 'redirect', 'new', NULL, 0), ('held', NULL, 'held', NULL, NULL, 0)",
      )
      .run();

    const available = await run((usernames) =>
      usernames.isAvailable("old", 0),
    );
    const renamed = await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("oscar", "account-1", 0);

        return yield* usernames.rename("account-1", "old", 5, day);
      }),
    );
    const swept = await run((usernames) => usernames.releaseExpired(0));

    expect(available).toBe(true);
    expect(renamed).toMatchObject({ _tag: "renamed", to: { name: "old" } });
    expect(createdAt("old")).toBe(5);
    expect(swept).toBe(1);
    expect(await run((usernames) => usernames.byName("held"))).toBeNull();
  });

  it("answers no-name when an account without a name renames", async () => {
    const renamed = await run((usernames) =>
      usernames.rename("account-1", "oscar", 1_000, day),
    );

    expect(renamed).toEqual({ _tag: "no-name" });
    expect(usernameCount()).toBe(0);
  });

  it("frees redirect and held names after their hold", async () => {
    await run((usernames) =>
      Effect.gen(function* () {
        yield* usernames.claim("old", "account-1", 0);
        yield* usernames.rename("account-1", "new", 0, day);
        yield* usernames.claim("held", "account-2", 0);
        yield* usernames.release("held", day);
      }),
    );

    const early = await run((usernames) => usernames.releaseExpired(day - 1));
    const late = await run((usernames) => usernames.releaseExpired(day));

    expect(early).toBe(0);
    expect(late).toBe(2);
    expect(usernameCount()).toBe(1);
  });
});
