import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OAuthStates, type OAuthStatesService } from "./oauthStates";
import { createTestDatabase, type TestDatabase, withService } from "./testDatabase";

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const withOAuthStates = withService(OAuthStates, OAuthStates.layer);

const run = <A, E>(
  program: (states: OAuthStatesService) => Effect.Effect<A, E>,
) => withOAuthStates(test, program);

const stateCount = () =>
  (
    test.database
      .prepare("SELECT COUNT(*) AS count FROM oauth_states")
      .get() as { count: number }
  ).count;

/** The ids left in the table, in insertion order; no assertion needed. */
const stateIds = () =>
  test.database
    .prepare("SELECT id FROM oauth_states")
    .all()
    .flatMap((row) => (typeof row.id === "string" ? [row.id] : []));

describe("OAuthStates", () => {
  it("stores a sign-in state", async () => {
    const created = await run((states) =>
      states.create(
        {
          id: "state-token",
          service: "spotify",
          intent: "signin",
          requestedScopes: "user-read-recently-played",
          returnTo: "/",
          expiresAt: 600_000,
        },
        1_000,
      ),
    );

    expect(created).toEqual({
      id: "state-token",
      service: "spotify",
      intent: "signin",
      accountId: null,
      codeVerifier: null,
      nonceHash: null,
      tz: null,
      requestedScopes: "user-read-recently-played",
      returnTo: "/",
      createdAt: 1_000,
      expiresAt: 600_000,
    });
  });

  it("stores the account and the PKCE verifier for a link", async () => {
    const created = await run((states) =>
      states.create(
        {
          id: "state-token",
          service: "spotify",
          intent: "link",
          accountId: "account-1",
          codeVerifier: "verifier",
          nonceHash: "nonce-hash",
          requestedScopes: "playlist-modify-private",
          returnTo: "/settings/connections",
          expiresAt: 600_000,
        },
        1_000,
      ),
    );

    expect(created?.accountId).toBe("account-1");
    expect(created?.codeVerifier).toBe("verifier");
    expect(created?.nonceHash).toBe("nonce-hash");
    expect(created?.returnTo).toBe("/settings/connections");
  });

  it("consumes a state exactly once", async () => {
    await run((states) =>
      states.create(
        {
          id: "state-token",
          service: "spotify",
          intent: "signin",
          requestedScopes: "",
          returnTo: "/",
          expiresAt: 600_000,
        },
        1_000,
      ),
    );

    const [first, second] = await run((states) =>
      Effect.gen(function* () {
        const first = yield* states.consume("state-token", 2_000);
        const second = yield* states.consume("state-token", 2_000);

        return [first, second] as const;
      }),
    );

    expect(first?.id).toBe("state-token");
    expect(second).toBeNull();
    expect(stateCount()).toBe(0);
  });

  it("deletes an expired state and reports it as absent", async () => {
    await run((states) =>
      states.create(
        {
          id: "state-token",
          service: "spotify",
          intent: "signin",
          requestedScopes: "",
          returnTo: "/",
          expiresAt: 600_000,
        },
        1_000,
      ),
    );

    const consumed = await run((states) =>
      states.consume("state-token", 600_000),
    );

    expect(consumed).toBeNull();
    expect(stateCount()).toBe(0);
  });

  it("sweeps the states whose callback never arrived", async () => {
    await run((states) =>
      Effect.gen(function* () {
        yield* states.create(
          {
            id: "expired",
            service: "spotify",
            intent: "signin",
            requestedScopes: "",
            returnTo: "/",
            expiresAt: 1_000,
          },
          0,
        );
        yield* states.create(
          {
            id: "live",
            service: "spotify",
            intent: "signin",
            requestedScopes: "",
            returnTo: "/",
            expiresAt: 9_000,
          },
          0,
        );
      }),
    );

    const removed = await run((states) => states.removeExpired(5_000));

    expect(removed).toBe(1);
    expect(stateIds()).toEqual(["live"]);
  });
});
