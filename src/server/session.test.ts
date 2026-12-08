import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { randomToken, sha256Hex } from "./crypto";
import { Accounts } from "./db/accounts";
import { Sessions } from "./db/sessions";
import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import {
  Session,
  type SessionRequest,
  type SessionService,
  readSessionToken,
  sessionLifetimeMs,
} from "./session";

let test: TestDatabase;

const hour = 3_600_000;
const accountId = "account-1";

beforeEach(() => {
  test = createTestDatabase();
  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES (?, 'Oscar', 'UTC', 0, 0, 0)",
    )
    .run(accountId);
});

afterEach(() => test.close());

/** A movable clock, so expiry and rolling are tested without waiting. */
interface Clock {
  now: number;
}

const withSession = <A, E>(
  clock: Clock,
  program: (session: SessionService) => Effect.Effect<A, E>,
) =>
  test.run((sql) =>
    Effect.gen(function* () {
      return yield* program(yield* Session);
    }).pipe(
      Effect.provide(
        Session.layerWithClock(() => clock.now).pipe(
          Layer.provideMerge(Layer.mergeAll(Accounts.layer, Sessions.layer)),
        ),
      ),
      Effect.provideService(SqlClient, sql),
    ),
  );

const requestWithCookie = (cookie: string): SessionRequest => ({
  headers: { cookie },
});

const sessionRows = () =>
  test.database
    .prepare(
      "SELECT id, account_id AS accountId, expires_at AS expiresAt, last_seen_at AS lastSeenAt, user_agent AS userAgent FROM sessions ORDER BY id",
    )
    .all()
    .map((row) => ({
      id: String(row.id),
      accountId: String(row.accountId),
      expiresAt: Number(row.expiresAt),
      lastSeenAt: Number(row.lastSeenAt),
      userAgent: row.userAgent === null ? null : String(row.userAgent),
    }));

const lastSeenAt = () =>
  (
    test.database
      .prepare("SELECT last_seen_at AS lastSeenAt FROM accounts WHERE id = ?")
      .get(accountId) as { lastSeenAt: number }
  ).lastSeenAt;

describe("Session", () => {
  it("stores only the token's hash and sets a 30-day expiry", async () => {
    const clock: Clock = { now: 1_000_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, "Safari"),
    );

    const hash = await Effect.runPromise(sha256Hex(created.token));

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.session.id).toBe(hash);
    expect(sessionRows()).toEqual([
      {
        id: hash,
        accountId,
        expiresAt: clock.now + sessionLifetimeMs,
        lastSeenAt: clock.now,
        userAgent: "Safari",
      },
    ]);
    // The raw token never reaches the database.
    expect(sessionRows()[0]?.id).not.toBe(created.token);
  });

  it("resolves the account behind the request's cookie", async () => {
    const clock: Clock = { now: 1_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    const found = await withSession(clock, (session) =>
      session.resolve(
        requestWithCookie(`theme=dark; ss_session=${created.token}`),
      ),
    );

    expect(found?.account.id).toBe(accountId);
    expect(found?.account.displayName).toBe("Oscar");
    expect(found?.session.id).toBe(created.session.id);
  });

  it("accepts a native Request as well as effect/http's header record", async () => {
    const clock: Clock = { now: 1_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    const request = new Request("https://spotistats.test/api/session", {
      headers: { cookie: `ss_session=${created.token}` },
    });

    const found = await withSession(clock, (session) => session.resolve(request));

    expect(found?.session.id).toBe(created.session.id);
  });

  it("ignores missing, malformed and unknown cookies", async () => {
    const clock: Clock = { now: 1_000 };
    await withSession(clock, (session) => session.create(accountId, null));

    const requests: ReadonlyArray<SessionRequest> = [
      { headers: {} },
      { headers: { cookie: "theme=dark" } },
      { headers: { cookie: "ss_session=too-short" } },
      requestWithCookie(`ss_session=${randomToken()}`),
    ];

    for (const request of requests) {
      const found = await withSession(clock, (session) =>
        session.resolve(request),
      );

      expect(found, JSON.stringify(request)).toBeNull();
    }
  });

  it("reports an expired session as absent", async () => {
    const clock: Clock = { now: 0 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    clock.now = sessionLifetimeMs;

    const found = await withSession(clock, (session) =>
      session.resolve(requestWithCookie(`ss_session=${created.token}`)),
    );

    expect(found).toBeNull();
  });

  it("serves a session until the last millisecond of its window", async () => {
    const clock: Clock = { now: 0 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    clock.now = sessionLifetimeMs - 1;

    const found = await withSession(clock, (session) =>
      session.resolve(requestWithCookie(`ss_session=${created.token}`)),
    );

    expect(found?.session.id).toBe(created.session.id);
  });

  it("rolls the expiry at most once an hour", async () => {
    const clock: Clock = { now: 1_000_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    clock.now = 1_000_000 + 2 * hour;

    const rolled = await withSession(clock, (session) =>
      session.resolve(requestWithCookie(`ss_session=${created.token}`)),
    );

    expect(rolled?.session.lastSeenAt).toBe(clock.now);
    expect(rolled?.session.expiresAt).toBe(clock.now + sessionLifetimeMs);
    expect(lastSeenAt()).toBe(clock.now);

    const stored = sessionRows()[0];
    const withinTheHour = clock.now + hour / 2;

    clock.now = withinTheHour;

    const again = await withSession(clock, (session) =>
      session.resolve(requestWithCookie(`ss_session=${created.token}`)),
    );

    expect(again?.session.id).toBe(created.session.id);
    // Neither row moved: the next write waits for a full hour.
    expect(sessionRows()[0]).toEqual(stored);
    expect(lastSeenAt()).toBe(rolled?.session.lastSeenAt);
  });

  it("stops resolving a soft-deleted account's session", async () => {
    const clock: Clock = { now: 1_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    test.database
      .prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?")
      .run(clock.now, accountId);

    const found = await withSession(clock, (session) =>
      session.resolve(requestWithCookie(`ss_session=${created.token}`)),
    );

    expect(found).toBeNull();
    // The row is kept for the sweep, only the resolution stops.
    expect(sessionRows()).toHaveLength(1);
  });

  it("destroys one session and reports a repeat as absent", async () => {
    const clock: Clock = { now: 1_000 };
    const created = await withSession(clock, (session) =>
      session.create(accountId, null),
    );

    const [first, second, junk] = await withSession(clock, (session) =>
      Effect.all([
        session.destroy(created.token),
        session.destroy(created.token),
        session.destroy("not-a-token"),
      ]),
    );

    expect([first, second, junk]).toEqual([true, false, false]);
    expect(sessionRows()).toHaveLength(0);
  });
});

describe("readSessionToken", () => {
  it("picks our cookie out of the header and nothing else", () => {
    expect(readSessionToken({ headers: {} })).toBeNull();
    expect(
      readSessionToken({ headers: { cookie: "theme=dark; ss_session=abc" } }),
    ).toBe("abc");
    expect(
      readSessionToken({ headers: { cookie: "ss_session=abc; theme=dark" } }),
    ).toBe("abc");
    expect(readSessionToken({ headers: { cookie: "ss_session2=abc" } })).toBeNull();
  });

  it("reads a native Headers object", () => {
    const headers = new Headers({ cookie: "ss_session=xyz" });

    expect(readSessionToken({ headers })).toBe("xyz");
  });
});
