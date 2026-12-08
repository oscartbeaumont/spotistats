import { Effect, Layer, Option } from "effect";

import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities, type Identity } from "./db/identities";
import { Sessions } from "./db/sessions";
import { CloudflareEnvLive, type Env } from "./env";
import { Flags } from "./flags";
import { musicServices } from "./services";
import { isServiceId, type NowPlaying } from "./services/model";
import { MusicServices, type MusicServicesService } from "./services/registry";
import { IdentityTokens, type IdentityTokensService } from "./services/tokens";
import { Session } from "./session";

/**
 * `GET /api/now-playing`: the current track for the signed-in account.
 *
 * This is a raw route rather than part of the `HttpApi` because the overview
 * polls it every 15 seconds and the answer is usually "nothing is playing": a
 * 200 with a JSON `null`. The service registry and the token store are built
 * per request with the account as the Flagship targeting key (T02, T10), so a
 * service flag can be rolled out to one account.
 *
 * A provider failure for one connection falls through to the next, so an
 * expired token on one service never hides a track another service reports.
 * Every skipped connection is logged and every declared failure is handled by
 * name: only an unexpected failure reaches the route's 502.
 */

export const nowPlayingPath = "/api/now-playing";

/** Spotify is polled first, then Last.fm (ARCHITECTURE §6.3). */
const order = (identity: Identity): number => {
  if (identity.service === "spotify") return 0;
  if (identity.service === "lastfm") return 1;

  return 2;
};

/** Logs a skipped connection and moves on to the next one. */
const skip = (identity: Identity, tag: string, detail: string) =>
  Effect.sync(() => {
    console.warn(
      `Now playing: skipping ${identity.service} connection ${identity.id} (${tag}: ${detail})`,
    );
  }).pipe(Effect.as(Option.none<NowPlaying>()));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

/** The services and token store the route uses; tests inject both. */
export interface NowPlayingOptions {
  /** Override the service registry source (tests, and a future fixture mode). */
  readonly music?: MusicServicesService;
  /** The token store, so a test never needs a real encryption key. */
  readonly tokens?: IdentityTokensService;
  /** The clock used when marking a rejected token for re-authorisation. */
  readonly now?: () => number;
}

export const createNowPlayingHandler =
  (env: Env, options: NowPlayingOptions = {}) =>
  async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);

    if (url.pathname !== nowPlayingPath) return null;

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

      if (resolved === null) return json({ error: "Unauthorized" }, 401);

      // Built for this account, so its service flags and its connections are
      // the only ones this request can see.
      const musicLayer =
        options.music !== undefined
          ? Layer.succeed(MusicServices, options.music)
          : MusicServices.layer(musicServices(env)).pipe(
              Layer.provide(Flags.layer(env, resolved.account.id)),
            );
      const dataLayer = Identities.layer.pipe(Layer.provide(database));
      const dependencies = Layer.merge(musicLayer, dataLayer);
      const tokensLayer =
        options.tokens !== undefined
          ? Layer.succeed(IdentityTokens, options.tokens)
          : IdentityTokens.layer({ now }).pipe(
              Layer.provideMerge(dependencies),
              Layer.provideMerge(CloudflareEnvLive(env)),
            );
      const runtimeLayer = Layer.merge(dependencies, tokensLayer);

      const found = yield* Effect.gen(function* () {
        const identities = yield* Identities;
        const music = yield* MusicServices;
        const tokens = yield* IdentityTokens;
        const rows = yield* identities.listByAccount(resolved.account.id);

        /**
         * A rejected token is not just this poll's problem: the connection is
         * marked the way the sync path marks it, so Settings can ask for a new
         * sign-in instead of retrying a dead token forever. IdentityTokens may
         * already have done this during a refresh; setting it again is
         * idempotent and keeps the two paths in step.
         */
        const reauthorise = (identity: Identity, message: string) =>
          Effect.gen(function* () {
            yield* skip(identity, "ServiceUnauthorized", message);

            yield* identities
              .setStatus(identity.id, "reauth_required", message, now())
              .pipe(
                Effect.catch((cause) =>
                  Effect.sync(() => {
                    console.error(
                      `Now playing: could not mark ${identity.service} connection ${identity.id} for re-auth`,
                      cause,
                    );
                  }),
                ),
              );

            return Option.none<NowPlaying>();
          });

        for (const identity of [...rows].sort((a, b) => order(a) - order(b))) {
          const serviceId = identity.service;

          if (identity.status !== "active" || !isServiceId(serviceId)) {
            continue;
          }

          const playing = yield* Effect.gen(function* () {
            const service = yield* music.get(serviceId);

            if (Option.isNone(service.nowPlaying)) return Option.none();

            const token = yield* tokens.get(identity);

            return yield* service.nowPlaying.value.nowPlaying({
              identityId: identity.id,
              externalUserId: identity.externalUserId,
              accessToken: token.accessToken,
              scopes: identity.scopes.split(" ").filter((scope) => scope !== ""),
            });
          }).pipe(
            // Only the declared service failures are expected here. Anything
            // else (a database failure, a wiring bug) reaches the route's 502
            // instead of masquerading as "nothing is playing".
            Effect.catchTags({
              ServiceUnauthorized: (error) =>
                reauthorise(identity, error.message),
              ServiceScopeMissing: (error) =>
                skip(identity, error._tag, error.scopes.join(" ")),
              ServiceNotSupported: (error) =>
                skip(identity, error._tag, error.capability),
              ServiceUpstreamError: (error) =>
                skip(
                  identity,
                  error._tag,
                  `${error.status ?? "network"}: ${error.message}`,
                ),
              ServiceDisabled: (error) => skip(identity, error._tag, error.service),
              ServiceRateLimited: (error) =>
                skip(identity, error._tag, `retry after ${error.retryAfterMs}ms`),
              ServiceQuotaExhausted: (error) =>
                skip(identity, error._tag, `resets at ${error.resetsAtMs}`),
              UpstreamLimiterUnavailable: (error) =>
                skip(identity, error._tag, error.message),
            }),
          );

          if (Option.isSome(playing)) {
            const current = playing.value;
            const track = current.track;

            return {
              service: identity.service,
              title: track.title,
              artists: track.artists,
              imageUrl: track.imageUrl ?? null,
              progressMs: current.progressMs ?? null,
              durationMs: track.durationMs ?? null,
              isPlaying: current.isPlaying,
            };
          }
        }

        return null;
      }).pipe(
        // No catch here: a typed failure that is not one of the per-identity
        // service tags (a database failure, a broken layer) must reach the
        // route's 502 instead of pretending nothing is playing.
        Effect.provide(runtimeLayer),
      );

      return json(found);
    }).pipe(
      Effect.provide(sessionLayer),
      Effect.catchIf(
        () => true,
        (cause) => {
          console.error("Now playing route failed", cause);

          return Effect.succeed(json({ error: "Unavailable" }, 502));
        },
      ),
    );

    try {
      return await Effect.runPromise(program);
    } catch (cause) {
      console.error("Now playing route failed unexpectedly", cause);

      return json({ error: "Unavailable" }, 502);
    }
  };
