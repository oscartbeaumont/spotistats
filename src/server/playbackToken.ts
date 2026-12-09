import { Effect, Layer } from "effect";

import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities, type Identity } from "./db/identities";
import { Sessions } from "./db/sessions";
import { CloudflareEnvLive, type Env } from "./env";
import { Flags } from "./flags";
import { musicServices } from "./services";
import { MusicServices } from "./services/registry";
import { spotifyPlaybackScopes } from "./services/spotify";
import { IdentityTokens, type IdentityTokensService } from "./services/tokens";
import { Session } from "./session";

/**
 * `GET /api/spotify/playback-token`: the access token the browser's Web
 * Playback SDK uses for Rewind (T35).
 *
 * The token is handed to the page for the SDK's `getOAuthToken` callback, so
 * it is a raw route like now-playing rather than an `HttpApi` endpoint whose
 * success value would be encoded by the shared contract. It is authenticated
 * by the session cookie and never cached.
 *
 * The answer distinguishes the three states the player can act on:
 * - 401: no session.
 * - 404: no Spotify connection to play from.
 * - 409: the connection exists but is not usable (missing playback scopes, or
 *   it needs re-authorisation).
 */

export const playbackTokenPath = "/api/spotify/playback-token";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const reason = (code: string, message: string, status: number) =>
  json({ error: code, message }, status);

/** The services the route uses; tests inject the token store. */
export interface PlaybackTokenOptions {
  /** The token store, so a test never needs a real encryption key. */
  readonly tokens?: IdentityTokensService;
  /** The clock the token store uses for expiry and refresh. */
  readonly now?: () => number;
}

/** The granted scopes a Spotify identity carries. */
const scopesOf = (identity: Pick<Identity, "scopes">): ReadonlySet<string> =>
  new Set(identity.scopes.split(/\s+/).filter((scope) => scope !== ""));

/** Whether the connection can drive playback with the scopes it was granted. */
export const hasPlaybackScopes = (identity: Pick<Identity, "scopes">): boolean => {
  const granted = scopesOf(identity);

  return spotifyPlaybackScopes.every((scope) => granted.has(scope));
};

export const createPlaybackTokenHandler =
  (env: Env, options: PlaybackTokenOptions = {}) =>
  async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);

    if (url.pathname !== playbackTokenPath) return null;

    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET" },
      });
    }

    const now = options.now ?? Date.now;
    const database = DatabaseLive(env.DB);
    const sessionLayer = Session.layer.pipe(
      Layer.provide(
        Layer.merge(Accounts.layer, Sessions.layer).pipe(Layer.provide(database)),
      ),
    );

    const program = Effect.gen(function* () {
      const session = yield* Session;
      const resolved = yield* session.resolve(request);

      if (resolved === null) {
        return reason("unauthorized", "Sign in to use Rewind playback.", 401);
      }

      const identitiesLayer = Identities.layer.pipe(Layer.provide(database));
      const musicLayer = MusicServices.layer(musicServices(env)).pipe(
        Layer.provide(Flags.layer(env, resolved.account.id)),
      );
      const tokensLayer =
        options.tokens !== undefined
          ? Layer.succeed(IdentityTokens, options.tokens)
          : IdentityTokens.layer({ now }).pipe(
              Layer.provideMerge(Layer.merge(musicLayer, identitiesLayer)),
              Layer.provideMerge(CloudflareEnvLive(env)),
            );
      const runtimeLayer = Layer.merge(
        Layer.merge(musicLayer, identitiesLayer),
        tokensLayer,
      );

      return yield* Effect.gen(function* () {
        const identities = yield* Identities;
        const tokens = yield* IdentityTokens;
        const rows = yield* identities.listByAccount(resolved.account.id);
        const spotify = rows.find((row) => row.service === "spotify");

        if (spotify === undefined) {
          return reason(
            "no-connection",
            "Connect Spotify in Settings to play your Rewind.",
            404,
          );
        }

        if (spotify.status !== "active") {
          return reason(
            "reauth-required",
            "Reconnect Spotify in Settings to play your Rewind.",
            409,
          );
        }

        if (!hasPlaybackScopes(spotify)) {
          return reason(
            "missing-scopes",
            "Reconnect Spotify in Settings to allow playback.",
            409,
          );
        }

        // A rejected or expired refresh token is the connection asking for a
        // new sign-in, not an outage.
        const token = yield* tokens
          .get(spotify)
          .pipe(
            Effect.catchTag("ServiceUnauthorized", () => Effect.succeed(null)),
          );

        if (token === null) {
          return reason(
            "reauth-required",
            "Reconnect Spotify in Settings to play your Rewind.",
            409,
          );
        }

        return json({
          accessToken: token.accessToken,
          expiresAtMs: token.expiresAtMs,
        });
      }).pipe(Effect.provide(runtimeLayer));
    }).pipe(
      Effect.provide(sessionLayer),
      // A provider or database failure is an outage, not a missing connection.
      Effect.catchIf(
        () => true,
        (cause) => {
          console.error("Playback token route failed", cause);

          return Effect.succeed(
            reason("unavailable", "Playback is unavailable right now.", 502),
          );
        },
      ),
    );

    try {
      return await Effect.runPromise(program);
    } catch (cause) {
      console.error("Playback token route failed unexpectedly", cause);

      return reason("unavailable", "Playback is unavailable right now.", 502);
    }
  };
