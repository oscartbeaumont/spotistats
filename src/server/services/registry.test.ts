import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "vitest";

import { Flags, type FlagsSource } from "../flags";
import { CAPABILITIES } from "./capabilities";
import { ServiceDisabled, ServiceNotSupported } from "./errors";
import type { MusicService } from "./MusicService";
import { MusicServices, type MusicServicesService } from "./registry";
import { emptyReader, fakeService } from "./testDoubles";

/** Runs a program against a registry built from `services`, with `source` flags. */
const withRegistry = <A, E>(
  services: readonly MusicService[],
  source: FlagsSource,
  program: (registry: MusicServicesService) => Effect.Effect<A, E>,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const registry = yield* MusicServices;

      return yield* program(registry);
    }).pipe(
      Effect.provide(
        MusicServices.layer(services).pipe(Layer.provide(Flags.layer(source))),
      ),
    ),
  );

describe("get", () => {
  it("returns the registered service when its flag is on", async () => {
    const service = fakeService("spotify");

    const found = await withRegistry([service], {}, (registry) =>
      registry.get("spotify"),
    );

    expect(found).toBe(service);
  });

  it("fails ServiceDisabled when the service's flag is off", async () => {
    const service = fakeService("lastfm");

    const error = await withRegistry([service], {}, (registry) =>
      Effect.flip(registry.get("lastfm")),
    );

    expect(error).toBeInstanceOf(ServiceDisabled);
    expect(error).toMatchObject({ service: "lastfm" });
  });

  it("serves a service once its flag is turned on", async () => {
    const service = fakeService("lastfm");

    const found = await withRegistry(
      [service],
      { FLAGS_OVERRIDE: JSON.stringify({ "service-lastfm": true }) },
      (registry) => registry.get("lastfm"),
    );

    expect(found).toBe(service);
  });

  it("fails ServiceNotSupported when the build has no implementation", async () => {
    const error = await withRegistry([], {}, (registry) =>
      Effect.flip(registry.get("spotify")),
    );

    expect(error).toBeInstanceOf(ServiceNotSupported);
    expect(error).toMatchObject({
      service: "spotify",
      capability: "this build",
    });
  });
});

describe("enabled", () => {
  it("lists only registered services whose flag is on", async () => {
    const enabled = await withRegistry(
      [fakeService("spotify"), fakeService("lastfm"), fakeService("soundcloud")],
      { FLAGS_OVERRIDE: JSON.stringify({ "service-soundcloud": true }) },
      (registry) => registry.enabled(),
    );

    expect(enabled).toEqual(["spotify", "soundcloud"]);
  });

  it("is empty when no implementation is registered", async () => {
    const enabled = await withRegistry([], {}, (registry) => registry.enabled());

    expect(enabled).toEqual([]);
  });
});

describe("capabilities", () => {
  it("reports what a fake that only reads a library can do", async () => {
    const service = fakeService("spotify", {
      libraryRead: Option.some(emptyReader),
    });

    const capabilities = await withRegistry([service], {}, (registry) =>
      Effect.succeed(registry.capabilities("spotify")),
    );

    expect(capabilities.library).toEqual({
      playlists: "read",
      likedTracks: "read",
      savedAlbums: "read",
      followedArtists: "read",
    });
    expect(capabilities.writeBatch).toBe("none");
    expect(capabilities.history.api).toBe("none");
  });

  it("falls back to the table for a service this build does not register", async () => {
    const capabilities = await withRegistry([], {}, (registry) =>
      Effect.succeed(registry.capabilities("lastfm")),
    );

    expect(capabilities).toBe(CAPABILITIES.lastfm);
  });
});

const lastfmFlag = (on: boolean): FlagsSource => ({
  FLAGS_OVERRIDE: JSON.stringify({ "service-lastfm": on }),
});

describe("flags", () => {
  it("follows a flag that changes between requests", async () => {
    const service = fakeService("lastfm");
    const source = lastfmFlag;

    const off = await withRegistry([service], source(false), (registry) =>
      Effect.flip(registry.get("lastfm")),
    );
    const on = await withRegistry([service], source(true), (registry) =>
      registry.get("lastfm"),
    );

    expect(off).toBeInstanceOf(ServiceDisabled);
    expect(on).toBe(service);
  });
});