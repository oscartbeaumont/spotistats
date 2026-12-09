import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { Flags } from "../flags";
import { decryptToken, encryptToken } from "../crypto";
import {
  Identities,
  type IdentitiesService,
  type Identity,
} from "../db/identities";
import { CloudflareEnvLive, type Env } from "../env";
import { ServiceUnauthorized } from "./errors";
import type { MusicService } from "./MusicService";
import { MusicServices } from "./registry";
import { fakeAuth, fakeService, fakeTokens } from "./testDoubles";
import { IdentityTokens, type IdentityTokensService } from "./tokens";

/** A valid key of the shape `TOKEN_ENCRYPTION_KEY` has: 32 bytes, base64. */
const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

const env = { TOKEN_ENCRYPTION_KEY: key } as Env;

const now = 1_760_000_000_000;

const seal = (plaintext: string) => Effect.runPromise(encryptToken(key, plaintext));

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  id: "identity-1",
  accountId: "account-1",
  service: "spotify",
  externalUserId: "external-1",
  displayName: null,
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "read",
  accessTokenEnc: null,
  accessExpiresAt: null,
  refreshTokenEnc: null,
  status: "active",
  historySync: "off",
  historyConsentedAt: null,
  syncCursor: null,
  nextSyncAfter: 0,
  lastSyncAt: null,
  lastError: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

interface Spies {
  readonly byId: Mock<IdentitiesService["byId"]>;
  readonly setStatus: Mock<IdentitiesService["setStatus"]>;
  readonly updateTokens: Mock<IdentitiesService["updateTokens"]>;
}

const run = <A, E>(
  service: MusicService,
  spies: Spies,
  program: (tokens: IdentityTokensService) => Effect.Effect<A, E>,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const tokens = yield* IdentityTokens;

      return yield* program(tokens);
    }).pipe(
      Effect.provide(
        IdentityTokens.layer({ now: () => now }).pipe(
          Layer.provide(
            Layer.mergeAll(
              CloudflareEnvLive(env),
              Layer.mock(Identities, {
                byId: spies.byId,
                setStatus: spies.setStatus,
                updateTokens: spies.updateTokens,
              }),
              MusicServices.layer([service]).pipe(
                Layer.provide(Flags.layer({})),
              ),
            ),
          ),
        ),
      ),
    ),
  );

const spies = (): Spies => ({
  byId: vi.fn<IdentitiesService["byId"]>(() => Effect.succeed(null)),
  setStatus: vi.fn<IdentitiesService["setStatus"]>(() => Effect.succeed(true)),
  updateTokens: vi.fn<IdentitiesService["updateTokens"]>(() =>
    Effect.succeed(true),
  ),
});

interface Failure {
  readonly _tag: string;
  readonly service?: string;
  readonly status?: number | null;
  readonly retryAfterMs?: number;
  readonly scopes?: readonly string[];
  readonly message?: string;
}

const failureOf = (promise: Promise<unknown>): Promise<Failure> =>
  promise.then(
    () => {
      throw new Error("Expected the program to fail");
    },
    (error: Failure) => error,
  );

beforeEach(() => vi.clearAllMocks());

describe("a healthy token", () => {
  it("opens the stored token without refreshing", async () => {
    const accessTokenEnc = await seal("access-fresh");
    const refresh = vi.fn(() => Effect.succeed(fakeTokens));
    const service = fakeService("spotify", {
      auth: fakeAuth({ refresh }),
    });
    const s = spies();

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc,
          accessExpiresAt: now + 10 * 60_000,
          refreshTokenEnc: "unused",
        }),
      ),
    );

    expect(result).toEqual({
      accessToken: "access-fresh",
      expiresAtMs: now + 10 * 60_000,
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(s.updateTokens).not.toHaveBeenCalled();
  });

  it("returns a token with no expiry as-is", async () => {
    const accessTokenEnc = await seal("access-forever");
    const service = fakeService("spotify");
    const s = spies();

    const result = await run(service, s, (tokens) =>
      tokens.get(identity({ accessTokenEnc, accessExpiresAt: null })),
    );

    expect(result).toEqual({
      accessToken: "access-forever",
      expiresAtMs: null,
    });
  });
});

describe("refreshing", () => {
  it("refreshes a migrated connection that only stores a refresh token", async () => {
    // The pre-rebuild app kept refresh tokens only, so every migrated
    // identity starts like this; marking it for re-auth stopped every sync.
    const refreshTokenEnc = await seal("refresh-legacy");
    const refresh = vi.fn(() =>
      Effect.succeed({
        accessToken: "access-new",
        refreshToken: "refresh-legacy",
        expiresInMs: 3_600_000,
        scopes: ["read"],
      }),
    );
    const service = fakeService("spotify", { auth: fakeAuth({ refresh }) });
    const s = spies();

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({ accessTokenEnc: null, accessExpiresAt: null, refreshTokenEnc }),
      ),
    );

    expect(refresh).toHaveBeenCalledWith({
      refreshToken: "refresh-legacy",
      externalUserId: "external-1",
    });
    expect(result).toEqual({ accessToken: "access-new", expiresAtMs: now + 3_600_000 });
    expect(s.setStatus).not.toHaveBeenCalled();
    expect(s.updateTokens).toHaveBeenCalledOnce();
  });

  it("refreshes a token that expires within a minute and persists the result", async () => {
    const accessTokenEnc = await seal("access-old");
    const refreshTokenEnc = await seal("refresh-old");
    const refresh = vi.fn(() =>
      Effect.succeed({
        accessToken: "access-new",
        refreshToken: "refresh-new",
        expiresInMs: 3_600_000,
        scopes: ["read"],
      }),
    );
    const service = fakeService("spotify", {
      auth: fakeAuth({ refresh }),
    });
    const s = spies();

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc,
          accessExpiresAt: now + 30_000,
          refreshTokenEnc,
        }),
      ),
    );

    expect(refresh).toHaveBeenCalledWith({
      refreshToken: "refresh-old",
      externalUserId: "external-1",
    });
    expect(result).toEqual({
      accessToken: "access-new",
      expiresAtMs: now + 3_600_000,
    });

    expect(s.updateTokens).toHaveBeenCalledOnce();
    const [id, stored, at] = s.updateTokens.mock.calls[0] as [
      string,
      {
        accessTokenEnc: string;
        accessExpiresAt: number;
        refreshTokenEnc?: string;
      },
      number,
    ];

    expect(id).toBe("identity-1");
    expect(at).toBe(now);
    expect(stored.accessExpiresAt).toBe(now + 3_600_000);
    await expect(
      Effect.runPromise(decryptToken(key, stored.accessTokenEnc)),
    ).resolves.toBe("access-new");
    expect(stored.refreshTokenEnc).toBeDefined();
    await expect(
      Effect.runPromise(decryptToken(key, stored.refreshTokenEnc ?? "")),
    ).resolves.toBe("refresh-new");
  });

  it("keeps the stored refresh token when the provider does not rotate it", async () => {
    const accessTokenEnc = await seal("access-old");
    const refreshTokenEnc = await seal("refresh-old");
    const service = fakeService("spotify", {
      auth: fakeAuth({
        refresh: () =>
          Effect.succeed({ ...fakeTokens, refreshToken: null }),
      }),
    });
    const s = spies();

    await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc,
          accessExpiresAt: now + 1,
          refreshTokenEnc,
        }),
      ),
    );

    expect(s.updateTokens).toHaveBeenCalledWith(
      "identity-1",
      {
        accessTokenEnc: expect.any(String),
        accessExpiresAt: now + fakeTokens.expiresInMs!,
        refreshTokenEnc: undefined,
      },
      now,
    );
  });

  it("marks the connection reauth_required when the refresh is rejected", async () => {
    const accessTokenEnc = await seal("access-old");
    const refreshTokenEnc = await seal("refresh-old");
    const service = fakeService("spotify", {
      auth: fakeAuth({
        refresh: () =>
          Effect.fail(
            new ServiceUnauthorized({
              service: "spotify",
              message: "refresh token expired",
            }),
          ),
      }),
    });
    const s = spies();

    const error = await failureOf(
      run(service, s, (tokens) =>
        tokens.get(
          identity({
            accessTokenEnc,
            accessExpiresAt: now + 1,
            refreshTokenEnc,
          }),
        ),
      ),
    );

    expect(error).toMatchObject({
      _tag: "ServiceUnauthorized",
      message: "refresh token expired",
    });
    expect(s.setStatus).toHaveBeenCalledWith(
      "identity-1",
      "reauth_required",
      "refresh token expired",
      now,
    );
    expect(s.updateTokens).not.toHaveBeenCalled();
  });
});

describe("concurrent refreshes", () => {
  it("uses a newer stored token instead of refreshing", async () => {
    const oldAccess = await seal("access-old");
    const newAccess = await seal("access-new");
    const oldRefresh = await seal("refresh-old");
    const refresh = vi.fn(() =>
      Effect.fail(
        new ServiceUnauthorized({
          service: "spotify",
          message: "invalid_grant",
        }),
      ),
    );
    const service = fakeService("spotify", { auth: fakeAuth({ refresh }) });
    const s = spies();

    // The other request already refreshed and stored a healthy token.
    s.byId.mockReturnValue(
      Effect.succeed(
        identity({
          accessTokenEnc: newAccess,
          accessExpiresAt: now + 3_600_000,
        }),
      ),
    );

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc: oldAccess,
          accessExpiresAt: now + 1,
          refreshTokenEnc: oldRefresh,
        }),
      ),
    );

    expect(result).toEqual({
      accessToken: "access-new",
      expiresAtMs: now + 3_600_000,
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(s.setStatus).not.toHaveBeenCalled();
    expect(s.updateTokens).not.toHaveBeenCalled();
  });

  it("does not mark reauth when another refresh wins the race", async () => {
    const oldAccess = await seal("access-old");
    const oldRefresh = await seal("refresh-old");
    const newAccess = await seal("access-new");
    const newRefresh = await seal("refresh-new");
    const refresh = vi.fn(() =>
      Effect.fail(
        new ServiceUnauthorized({
          service: "spotify",
          message: "invalid_grant",
        }),
      ),
    );
    const service = fakeService("spotify", { auth: fakeAuth({ refresh }) });
    const s = spies();

    // The first read is the stale row this call started with; by the time the
    // refresh is rejected, the winner has stored its own tokens.
    s.byId
      .mockReturnValueOnce(
        Effect.succeed(
          identity({
            accessTokenEnc: oldAccess,
            accessExpiresAt: now + 1,
            refreshTokenEnc: oldRefresh,
          }),
        ),
      )
      .mockReturnValueOnce(
        Effect.succeed(
          identity({
            accessTokenEnc: newAccess,
            accessExpiresAt: now + 3_600_000,
            refreshTokenEnc: newRefresh,
          }),
        ),
      );

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc: oldAccess,
          accessExpiresAt: now + 1,
          refreshTokenEnc: oldRefresh,
        }),
      ),
    );

    expect(result).toEqual({
      accessToken: "access-new",
      expiresAtMs: now + 3_600_000,
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(s.setStatus).not.toHaveBeenCalled();
  });

  it("retries once with a refresh token another caller rotated", async () => {
    const oldAccess = await seal("access-old");
    const oldRefresh = await seal("refresh-old");
    const newRefresh = await seal("refresh-new");
    const refresh = vi
      .fn()
      .mockReturnValueOnce(
        Effect.fail(
          new ServiceUnauthorized({
            service: "spotify",
            message: "invalid_grant",
          }),
        ),
      )
      .mockReturnValueOnce(
        Effect.succeed({
          ...fakeTokens,
          accessToken: "access-retried",
        }),
      );
    const service = fakeService("spotify", { auth: fakeAuth({ refresh }) });
    const s = spies();

    s.byId
      .mockReturnValueOnce(
        Effect.succeed(
          identity({
            accessTokenEnc: oldAccess,
            accessExpiresAt: now + 1,
            refreshTokenEnc: oldRefresh,
          }),
        ),
      )
      .mockReturnValueOnce(
        Effect.succeed(
          identity({
            accessTokenEnc: oldAccess,
            accessExpiresAt: now + 1,
            refreshTokenEnc: newRefresh,
          }),
        ),
      );

    const result = await run(service, s, (tokens) =>
      tokens.get(
        identity({
          accessTokenEnc: oldAccess,
          accessExpiresAt: now + 1,
          refreshTokenEnc: oldRefresh,
        }),
      ),
    );

    expect(refresh).toHaveBeenNthCalledWith(1, {
      refreshToken: "refresh-old",
      externalUserId: "external-1",
    });
    expect(refresh).toHaveBeenNthCalledWith(2, {
      refreshToken: "refresh-new",
      externalUserId: "external-1",
    });
    expect(result).toEqual({
      accessToken: "access-retried",
      expiresAtMs: now + 3_600_000,
    });
    expect(s.updateTokens).toHaveBeenCalledOnce();
    expect(s.setStatus).not.toHaveBeenCalled();
  });
});
describe("unusable connections", () => {
  it("asks for a new sign-in when no access token is stored", async () => {
    const service = fakeService("spotify");
    const s = spies();

    const error = await failureOf(
      run(service, s, (tokens) => tokens.get(identity())),
    );

    expect(error).toMatchObject({ _tag: "ServiceUnauthorized" });
    expect(s.setStatus).toHaveBeenCalledWith(
      "identity-1",
      "reauth_required",
      "No access token is stored for this connection.",
      now,
    );
  });

  it("asks for a new sign-in when the token expired with no refresh token", async () => {
    const accessTokenEnc = await seal("access-old");
    const service = fakeService("spotify");
    const s = spies();

    const error = await failureOf(
      run(service, s, (tokens) =>
        tokens.get(
          identity({ accessTokenEnc, accessExpiresAt: now + 1 }),
        ),
      ),
    );

    expect(error).toMatchObject({ _tag: "ServiceUnauthorized" });
    expect(s.setStatus).toHaveBeenCalledWith(
      "identity-1",
      "reauth_required",
      "The access token expired and there is no refresh token.",
      now,
    );
  });

  it("asks for a new sign-in when the sealed token cannot be opened", async () => {
    const service = fakeService("spotify");
    const s = spies();

    const error = await failureOf(
      run(service, s, (tokens) =>
        tokens.get(
          identity({
            accessTokenEnc: "v1.not.a.token",
            accessExpiresAt: now + 10 * 60_000,
          }),
        ),
      ),
    );

    expect(error).toMatchObject({ _tag: "ServiceUnauthorized" });
    expect(s.setStatus).toHaveBeenCalledWith(
      "identity-1",
      "reauth_required",
      "The stored access token could not be decrypted.",
      now,
    );
  });
});