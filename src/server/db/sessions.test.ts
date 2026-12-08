import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sessions, type SessionsService } from "./sessions";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

const hour = 3_600_000;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withSessions = withService(Sessions, Sessions.layer);

const run = <A, E>(program: (sessions: SessionsService) => Effect.Effect<A, E>) =>
  withSessions(test, program);

const addAccount = (id: string) =>
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, 'Oscar', 'UTC', 0, 0, 0)",
    )
    .run(id);

const sessionCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM sessions")
      .get() as { count: number }
  ).count;

/** The ids left in the table, in insertion order; no assertion needed. */
const sessionIds = () =>
  test.database
    .prepare("SELECT id FROM sessions")
    .all()
    .flatMap((row) => (typeof row.id === "string" ? [row.id] : []));

beforeEach(() => {
  addAccount("account-1");
  addAccount("account-2");
});

describe("Sessions", () => {
  it("creates a session and reads it back", async () => {
    const created = await run((sessions) =>
      sessions.create(
        {
          id: "hashed-token",
          accountId: "account-1",
          expiresAt: 30 * 24 * hour,
          userAgent: "Safari",
        },
        1_000,
      ),
    );

    const found = await run((sessions) =>
      sessions.byId("hashed-token", 2_000),
    );

    expect(created).toEqual({
      id: "hashed-token",
      accountId: "account-1",
      createdAt: 1_000,
      expiresAt: 30 * 24 * hour,
      lastSeenAt: 1_000,
      userAgent: "Safari",
    });
    expect(found).toEqual(created);
  });

  it("reports unknown and expired sessions as absent", async () => {
    await run((sessions) =>
      sessions.create(
        { id: "hashed-token", accountId: "account-1", expiresAt: 5_000 },
        1_000,
      ),
    );

    const [live, expired, unknown] = await run((sessions) =>
      Effect.all([
        sessions.byId("hashed-token", 4_999),
        sessions.byId("hashed-token", 5_000),
        sessions.byId("nope", 1_000),
      ]),
    );

    expect(live?.id).toBe("hashed-token");
    expect(expired).toBeNull();
    expect(unknown).toBeNull();
  });

  it("extends a session at most once an hour", async () => {
    await run((sessions) =>
      sessions.create(
        { id: "hashed-token", accountId: "account-1", expiresAt: 10 * hour },
        0,
      ),
    );

    const [tooSoon, later] = await run((sessions) =>
      Effect.gen(function* () {
        const tooSoon = yield* sessions.touch(
          "hashed-token",
          hour - 1,
          11 * hour,
        );
        const later = yield* sessions.touch("hashed-token", hour, 12 * hour);

        return [tooSoon, later] as const;
      }),
    );

    const stored = await run((sessions) =>
      sessions.byId("hashed-token", hour),
    );

    expect(tooSoon).toBe(false);
    expect(later).toBe(true);
    expect(stored?.lastSeenAt).toBe(hour);
    expect(stored?.expiresAt).toBe(12 * hour);
  });

  it("removes one session", async () => {
    await run((sessions) =>
      sessions.create(
        { id: "hashed-token", accountId: "account-1", expiresAt: 5_000 },
        0,
      ),
    );

    const [removed, again] = await run((sessions) =>
      Effect.gen(function* () {
        const removed = yield* sessions.remove("hashed-token");
        const again = yield* sessions.remove("hashed-token");

        return [removed, again] as const;
      }),
    );

    expect([removed, again]).toEqual([true, false]);
    expect(sessionCount()).toBe(0);
  });

  it("removes every session of one account and no other", async () => {
    await run((sessions) =>
      Effect.gen(function* () {
        yield* sessions.create(
          { id: "one", accountId: "account-1", expiresAt: 5_000 },
          0,
        );
        yield* sessions.create(
          { id: "two", accountId: "account-1", expiresAt: 5_000 },
          0,
        );
        yield* sessions.create(
          { id: "three", accountId: "account-2", expiresAt: 5_000 },
          0,
        );
      }),
    );

    const removed = await run((sessions) =>
      sessions.removeByAccount("account-1"),
    );

    expect(removed).toBe(2);
    expect(sessionIds()).toEqual(["three"]);
  });

  it("sweeps expired sessions", async () => {
    await run((sessions) =>
      Effect.gen(function* () {
        yield* sessions.create(
          { id: "expired", accountId: "account-1", expiresAt: 1_000 },
          0,
        );
        yield* sessions.create(
          { id: "live", accountId: "account-1", expiresAt: 9_000 },
          0,
        );
      }),
    );

    const removed = await run((sessions) => sessions.removeExpired(5_000));

    expect(removed).toBe(1);
    expect(sessionIds()).toEqual(["live"]);
  });
});
