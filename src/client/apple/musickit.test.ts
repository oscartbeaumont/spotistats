import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AppleMusicConnectError,
  MusicKitLoadError,
  connectAppleMusic,
  resetMusicKit,
  type MusicKitDeps,
  type MusicKitInstance,
} from "./musickit";

const developerToken = {
  token: "developer-token",
  expiresAt: 1_800_000_000_000,
};

const connection = { connected: true as const, storefront: "us" };

const fakeMusicKit = (
  authorize: () => Promise<string> = async () => "music-user-token",
) => {
  const instance: MusicKitInstance = { authorize };
  const configure = vi.fn(async () => instance);

  return {
    api: { configure, getInstance: () => instance },
    configure,
  };
};

const deps = (overrides: Partial<MusicKitDeps> = {}): MusicKitDeps => {
  const { api } = fakeMusicKit();

  return {
    load: Effect.succeed(api),
    developerToken: Effect.succeed(developerToken),
    connect: () => Effect.succeed(connection),
    ...overrides,
  };
};

afterEach(() => {
  resetMusicKit();
  vi.unstubAllGlobals();
});

describe("connectAppleMusic", () => {
  it("configures MusicKit, authorises and posts the user token", async () => {
    const { api, configure } = fakeMusicKit();
    const connect = vi.fn();

    const result = await Effect.runPromise(
      connectAppleMusic({
        load: Effect.succeed(api),
        developerToken: Effect.succeed(developerToken),
        connect: (token) =>
          Effect.sync(() => {
            connect(token);

            return connection;
          }),
      }),
    );

    expect(configure).toHaveBeenCalledWith({
      developerToken: developerToken.token,
      app: { name: "Spotistats", build: "web" },
    });
    expect(connect).toHaveBeenCalledWith("music-user-token");
    expect(result).toEqual({ storefront: "us" });
  });

  it("reuses the configured instance while the developer token is unchanged", async () => {
    const { api, configure } = fakeMusicKit();
    const testDeps = deps({ load: Effect.succeed(api) });

    await Effect.runPromise(connectAppleMusic(testDeps));
    await Effect.runPromise(connectAppleMusic(testDeps));

    expect(configure).toHaveBeenCalledTimes(1);
  });

  it("reports a failed MusicKit load", async () => {
    await expect(
      Effect.runPromise(
        connectAppleMusic(
          deps({
            load: Effect.fail(
              new MusicKitLoadError({ message: "blocked by an extension" }),
            ),
          }),
        ),
      ),
    ).rejects.toMatchObject({ _tag: "MusicKitLoadError" });
  });

  it("reports a cancelled authorisation separately", async () => {
    const { api } = fakeMusicKit(async () => {
      throw new Error("user cancelled");
    });

    await expect(
      Effect.runPromise(
        connectAppleMusic(deps({ load: Effect.succeed(api) })),
      ),
    ).rejects.toMatchObject({ _tag: "AppleMusicAuthorizeError" });
  });

  it("keeps the status of a rejected connection", async () => {
    await expect(
      Effect.runPromise(
        connectAppleMusic(
          deps({
            connect: () =>
              Effect.fail(
                new AppleMusicConnectError({
                  status: 400,
                  message: "rejected",
                }),
              ),
          }),
        ),
      ),
    ).rejects.toMatchObject({
      _tag: "AppleMusicConnectError",
      status: 400,
    });
  });

  it("reports a missing developer token with its status", async () => {
    await expect(
      Effect.runPromise(
        connectAppleMusic(
          deps({
            developerToken: Effect.fail(
              new AppleMusicConnectError({
                status: 503,
                message: "misconfigured",
              }),
            ),
          }),
        ),
      ),
    ).rejects.toMatchObject({ _tag: "AppleMusicConnectError", status: 503 });
  });

  it("carries the status of a rejected developer-token response", async () => {
    const { api } = fakeMusicKit();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("missing", { status: 404 })),
    );

    await expect(
      Effect.runPromise(
        connectAppleMusic({ load: Effect.succeed(api) }),
      ),
    ).rejects.toMatchObject({ _tag: "AppleMusicConnectError", status: 404 });
  });

  it("carries the status when the Music User Token is rejected", async () => {
    const { api } = fakeMusicKit();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    );

    await expect(
      Effect.runPromise(
        connectAppleMusic({
          load: Effect.succeed(api),
          developerToken: Effect.succeed(developerToken),
        }),
      ),
    ).rejects.toMatchObject({ _tag: "AppleMusicConnectError", status: 401 });
  });
});
