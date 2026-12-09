import { Effect, Schema } from "effect";

import {
  AppleDeveloperToken,
  AppleMusicConnection,
} from "~/api";
import { errorMessage } from "~/lib/errors";

/**
 * The browser half of Apple Music (T15, T28).
 *
 * Sign in with Apple (the generic OAuth route) proves who the person is. This
 * file then loads MusicKit JS on demand, configures it with a developer token
 * from the Worker, calls `authorize()` to mint a Music User Token, and posts
 * that token back so the connection becomes usable. Nothing here holds a
 * token: the Music User Token is stored server-side in the identity row.
 *
 * MusicKit is loaded with a script tag rather than bundled because Apple's
 * licence requires its own script and because it is a large library only the
 * Apple screen needs. `musickitloaded` fires once the global is ready.
 */

export const musicKitScriptUrl =
  "https://js-cdn.music.apple.com/musickit/v3/musickit.js";

/** The script could not be loaded (offline, blocked, or unsupported browser). */
export class MusicKitLoadError extends Schema.TaggedError<
  MusicKitLoadError,
  { readonly brand: unique symbol }
>()("MusicKitLoadError", {
  message: Schema.String,
}) {}

/** MusicKit refused `authorize()`: cancelled, or the person is not signed in. */
export class AppleMusicAuthorizeError extends Schema.TaggedError<
  AppleMusicAuthorizeError,
  { readonly brand: unique symbol }
>()("AppleMusicAuthorizeError", {
  message: Schema.String,
}) {}

/** The Worker could not issue a developer token, or rejected the user token. */
export class AppleMusicConnectError extends Schema.TaggedError<
  AppleMusicConnectError,
  { readonly brand: unique symbol }
>()("AppleMusicConnectError", {
  status: Schema.NullOr(Schema.Finite),
  message: Schema.String,
}) {}

export type AppleMusicClientError =
  | MusicKitLoadError
  | AppleMusicAuthorizeError
  | AppleMusicConnectError;

/** The slice of MusicKit JS this build calls. */
export interface MusicKitInstance {
  authorize(): Promise<string>;
}

export interface MusicKitConfig {
  readonly developerToken: string;
  readonly app: { readonly name: string; readonly build: string };
}

export interface MusicKitGlobal {
  /** MusicKit v3 made this asynchronous; `getInstance` is only ready after it. */
  configure(config: MusicKitConfig): Promise<MusicKitInstance>;
  getInstance(): MusicKitInstance;
}

/**
 * The three side effects, injected so the flow is testable without a browser.
 * Every one of them fails with a declared error rather than throwing, so the
 * HTTP status survives without being fished out of an unknown object.
 */
export interface MusicKitDeps {
  readonly load: Effect.Effect<MusicKitGlobal, MusicKitLoadError>;
  readonly developerToken: Effect.Effect<
    AppleDeveloperToken,
    AppleMusicConnectError
  >;
  readonly connect: (
    musicUserToken: string,
  ) => Effect.Effect<AppleMusicConnection, AppleMusicConnectError>;
}

const musicKitGlobal = (): MusicKitGlobal | null => {
  const value = (globalThis as { readonly MusicKit?: MusicKitGlobal }).MusicKit;

  return value ?? null;
};

let scriptPromise: Promise<MusicKitGlobal> | null = null;

/** The script tag's promise; MusicKit signals readiness with an event. */
const loadScript = (): Promise<MusicKitGlobal> =>
  new Promise<MusicKitGlobal>((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("MusicKit needs a browser."));
      return;
    }

    document.addEventListener(
      "musickitloaded",
      () => {
        const loaded = musicKitGlobal();

        if (loaded === null) reject(new Error("MusicKit did not start."));
        else resolve(loaded);
      },
      { once: true },
    );

    const script = document.createElement("script");
    script.src = musicKitScriptUrl;
    script.async = true;
    script.addEventListener("error", () => {
      reject(new Error("MusicKit could not be loaded."));
    });
    document.head.insertAdjacentElement("beforeend", script);
  });

/**
 * Loads MusicKit JS once per page. A failed load clears the cached promise so
 * a retry after a network blip tries again rather than reusing the rejection;
 * the failure crosses the boundary as a declared error, not a throw.
 */
export const loadMusicKit: Effect.Effect<MusicKitGlobal, MusicKitLoadError> =
  Effect.gen(function* () {
    const existing = musicKitGlobal();

    if (existing !== null) return existing;

    const pending = scriptPromise ?? loadScript();

    scriptPromise = pending;

    return yield* Effect.tryPromise({
      try: () => pending,
      catch: (cause) =>
        new MusicKitLoadError({
          message: `MusicKit could not be loaded: ${errorMessage(cause)}`,
        }),
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          scriptPromise = null;
        }),
      ),
    );
  });

/** The body as unknown; the caller's schema decides whether it is usable. */
const readJson = (
  response: Response,
): Effect.Effect<unknown, AppleMusicConnectError> =>
  Effect.tryPromise({
    try: () => response.json<unknown>(),
    catch: (cause) =>
      new AppleMusicConnectError({
        status: response.status,
        message: `Spotistats: the response was not JSON: ${errorMessage(cause)}`,
      }),
  });

/** `GET /api/apple/developer-token`, for the MusicKit configuration. */
const fetchDeveloperToken = (): Effect.Effect<
  AppleDeveloperToken,
  AppleMusicConnectError
> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch("/api/apple/developer-token", {
          credentials: "same-origin",
          headers: { accept: "application/json" },
        }),
      catch: (cause) =>
        new AppleMusicConnectError({
          status: null,
          message: `Spotistats: the Apple developer token request failed: ${errorMessage(cause)}`,
        }),
    });

    if (!response.ok) {
      return yield* new AppleMusicConnectError({
        status: response.status,
        message: `Spotistats: the Apple developer token request failed (${response.status}).`,
      });
    }

    const body = yield* readJson(response);

    return yield* Schema.decodeUnknownEffect(AppleDeveloperToken)(body).pipe(
      Effect.mapError(
        () =>
          new AppleMusicConnectError({
            status: response.status,
            message: "Spotistats: the developer token response was unexpected.",
          }),
      ),
    );
  });

/** `POST /api/connections/apple-music/music-token`, attaching the user token. */
const postMusicToken = (
  musicUserToken: string,
): Effect.Effect<AppleMusicConnection, AppleMusicConnectError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch("/api/connections/apple-music/music-token", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({ musicUserToken }),
        }),
      catch: (cause) =>
        new AppleMusicConnectError({
          status: null,
          message: `Spotistats: Apple Music could not be connected: ${errorMessage(cause)}`,
        }),
    });

    if (!response.ok) {
      return yield* new AppleMusicConnectError({
        status: response.status,
        message: `Spotistats: Apple Music could not be connected (${response.status}).`,
      });
    }

    const body = yield* readJson(response);

    return yield* Schema.decodeUnknownEffect(AppleMusicConnection)(body).pipe(
      Effect.mapError(
        () =>
          new AppleMusicConnectError({
            status: response.status,
            message:
              "Spotistats: the Apple Music connection response was unexpected.",
          }),
      ),
    );
  });

const defaultDeps: MusicKitDeps = {
  load: loadMusicKit,
  developerToken: fetchDeveloperToken(),
  connect: postMusicToken,
};

let configuredToken: string | null = null;
let configuredInstance: MusicKitInstance | null = null;

/** Configures MusicKit, reusing the instance while the developer token is the same. */
const configure = async (
  api: MusicKitGlobal,
  developerToken: string,
): Promise<MusicKitInstance> => {
  if (configuredInstance !== null && configuredToken === developerToken) {
    return configuredInstance;
  }

  const instance = await api.configure({
    developerToken,
    app: { name: "Spotistats", build: "web" },
  });

  configuredInstance = instance;
  configuredToken = developerToken;

  return instance;
};

/** Clears the configured MusicKit instance; tests use it between cases. */
export const resetMusicKit = (): void => {
  configuredInstance = null;
  configuredToken = null;
  scriptPromise = null;
};

/**
 * Connects Apple Music for the signed-in person.
 *
 * The four steps fail differently, so each carries its own error: a blocked
 * script is `MusicKitLoadError`, a cancelled dialog is
 * `AppleMusicAuthorizeError`, and a rejected token is
 * `AppleMusicConnectError` with the status.
 */
export const connectAppleMusic = (
  overrides: Partial<MusicKitDeps> = {},
): Effect.Effect<
  { readonly storefront: string },
  AppleMusicClientError
> => {
  const deps: MusicKitDeps = { ...defaultDeps, ...overrides };

  return Effect.gen(function* () {
    const api = yield* deps.load;
    const developer = yield* deps.developerToken;

    const instance = yield* Effect.tryPromise({
      try: () => configure(api, developer.token),
      catch: (cause) =>
        new MusicKitLoadError({
          message: `MusicKit could not be configured: ${errorMessage(cause)}`,
        }),
    });

    const musicUserToken = yield* Effect.tryPromise({
      try: () => instance.authorize(),
      catch: (cause) =>
        new AppleMusicAuthorizeError({
          message: `Apple Music authorisation was not completed: ${errorMessage(cause)}`,
        }),
    });

    const connected = yield* deps.connect(musicUserToken);

    return { storefront: connected.storefront };
  });
};

/**
 * The same flow as a Promise, for a component that only needs the outcome.
 *
 * A rejected Promise carries the same declared error, so the caller's message
 * mapping still sees `MusicKitLoadError` and friends rather than a string.
 */
export const connectAppleMusicPromise = (
  overrides: Partial<MusicKitDeps> = {},
): Promise<{ readonly storefront: string }> =>
  Effect.runPromise(connectAppleMusic(overrides));
