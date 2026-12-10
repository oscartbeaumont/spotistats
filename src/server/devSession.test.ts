import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "./db/testDatabase";
import { createDevSessionHandler } from "./devSession";
import { SqliteD1 } from "./sqliteD1";

/**
 * The development sign-in's identity list, which lets QA scenarios review the
 * signed-in pages that need a connection. It never holds a credential.
 */

let test: TestDatabase;

beforeEach(() => {
  test = createTestDatabase();
});

afterEach(() => test.close());

const signIn = async (body: unknown): Promise<Response> => {
  const handler = createDevSessionHandler({
    DB: new SqliteD1(test.database),
    DEV_SESSION: "on",
  });

  return (
    (await handler(
      new Request("http://localhost/__dev/session", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    )) ?? new Response(null, { status: 500 })
  );
};

interface IdentityRow {
  readonly account_id: string;
  readonly service: string;
  readonly external_user_id: string;
  readonly display_name: string | null;
  readonly access_token_enc: string | null;
  readonly refresh_token_enc: string | null;
  readonly history_sync: string;
}

const text = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

const rows = (): readonly IdentityRow[] =>
  test.database
    .prepare(
      "SELECT account_id, service, external_user_id, display_name, access_token_enc, refresh_token_enc, history_sync FROM identities ORDER BY service",
    )
    .all()
    .map((row) => ({
      account_id: String(row.account_id ?? ""),
      service: String(row.service ?? ""),
      external_user_id: String(row.external_user_id ?? ""),
      display_name: text(row.display_name),
      access_token_enc: text(row.access_token_enc),
      refresh_token_enc: text(row.refresh_token_enc),
      history_sync: String(row.history_sync ?? ""),
    }));

describe("development sign-in", () => {
  it("creates an account and a session with no connections by default", async () => {
    const response = await signIn({ displayName: "Dana Lopez" });

    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toMatch(/ss_session=/);
    expect(rows()).toEqual([]);
  });

  it("links the requested services without a credential", async () => {
    const response = await signIn({
      displayName: "Dana Lopez",
      identities: [
        { service: "spotify", displayName: "danalopez" },
        { service: "lastfm", externalUserId: "danalopez" },
      ],
    });

    expect(response.status).toBe(201);

    const body: { account: { id: string } } = await response.json();
    const identities = rows();

    expect(identities.map((row) => row.service)).toEqual(["lastfm", "spotify"]);
    expect(identities[0]).toMatchObject({
      account_id: body.account.id,
      external_user_id: "danalopez",
      display_name: "Dana Lopez",
      access_token_enc: null,
      refresh_token_enc: null,
    });
    expect(identities[1]).toMatchObject({
      external_user_id: `qa-${body.account.id}-spotify`,
      display_name: "danalopez",
    });
  });

  it("links the services shorthand and turns history on for linkService", async () => {
    const response = await signIn({
      displayName: "Dana",
      services: ["spotify", "lastfm"],
      linkService: "spotify",
    });

    expect(response.status).toBe(201);

    const identities = rows();

    expect(identities.map((row) => row.service)).toEqual(["lastfm", "spotify"]);
    expect(identities[0]).toMatchObject({
      display_name: "Dana",
      history_sync: "off",
    });
    expect(identities[1]).toMatchObject({
      display_name: "Dana",
      history_sync: "on",
    });
  });

  it("ignores unknown services and a duplicate of one already linked", async () => {
    const response = await signIn({
      identities: [
        { service: "not-a-service" },
        { service: "spotify" },
        { service: "spotify", displayName: "second" },
      ],
    });

    expect(response.status).toBe(201);
    expect(rows().map((row) => row.service)).toEqual(["spotify"]);
  });

  it("gives a seeded public profile the avatar of a connected service", async () => {
    const response = await signIn({
      identities: [
        { service: "lastfm", avatarUrl: "https://example.test/lastfm.png" },
        { service: "spotify", avatarUrl: "https://example.test/spotify.png" },
      ],
      publicProfile: "qaavatar",
    });

    expect(response.status).toBe(201);

    const body: { account: { id: string } } = await response.json();
    const profile = test.database
      .prepare(
        "SELECT avatar_service AS avatarService FROM profiles WHERE account_id = ?",
      )
      .get(body.account.id) as { avatarService: string | null } | undefined;

    expect(profile).toEqual({ avatarService: "spotify" });

    expect(
      test.database
        .prepare(
          "SELECT avatar_url AS avatarUrl FROM identities WHERE account_id = ? ORDER BY service",
        )
        .all(body.account.id),
    ).toEqual([
      { avatarUrl: "https://example.test/lastfm.png" },
      { avatarUrl: "https://example.test/spotify.png" },
    ]);
  });

  it("does not exist without the explicit opt-in", async () => {
    // FLAGS_OVERRIDE alone must not grow an account-creating endpoint.
    for (const source of [
      { DB: new SqliteD1(test.database) },
      { DB: new SqliteD1(test.database), DEV_SESSION: "off" },
    ]) {
      const handler = createDevSessionHandler(source);
      const response = await handler(
        new Request("http://localhost/__dev/session", {
          method: "POST",
          body: JSON.stringify({ displayName: "Dana Lopez" }),
        }),
      );

      expect(response).toBeNull();
    }

    expect(rows()).toEqual([]);
  });

  it("rejects another method on the route", async () => {
    const handler = createDevSessionHandler({
      DB: new SqliteD1(test.database),
      DEV_SESSION: "on",
    });
    const response = await handler(
      new Request("http://localhost/__dev/session", { method: "GET" }),
    );

    expect(response?.status).toBe(405);
  });
});
