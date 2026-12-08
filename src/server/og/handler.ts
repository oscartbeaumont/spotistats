import { Effect, Layer } from "effect";

import { UpstreamError } from "~/api";
import { ogCardVersion, siteUrl } from "~/lib/seo";

import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Profiles as ProfilesRepo } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { Usernames } from "../db/usernames";
import { CloudflareEnvLive, type Env } from "../env";
import { Flags } from "../flags";
import { ProfileService, type PublicProfileResolution } from "../profiles";
import { Session } from "../session";
import { UserStores, UserStoresLive } from "../userStore/client";
import type { UserCard } from "./model";
import { renderPng, siteCardNode, userCardNode } from "./render";
import { createOgRoutes, type MeCardOutcome } from "./routes";

/**
 * The Worker half of the image routes.
 *
 * `routes.ts` owns the HTTP rules; this module supplies the three things they
 * need from the running Worker: the public profile lookup, the signed-in
 * card's data, and the Satori renderer. It is separate from the middleware so
 * the middleware tests never load wasm.
 */

const cardFailure = (cause: unknown): UpstreamError =>
  new UpstreamError({
    service: "user-store",
    message: `Failed to read the public summary: ${cause instanceof Error ? cause.message : String(cause)}`,
    status: null,
  });

export const createOgHandler = (env: Env) => {
  const database = DatabaseLive(env.DB);
  const platform = Layer.merge(database, CloudflareEnvLive(env));

  const repositories = Layer.mergeAll(
    ProfilesRepo.layer,
    Usernames.layer,
    Accounts.layer,
  ).pipe(Layer.provide(platform));

  const userStores = UserStoresLive.pipe(Layer.provide(platform));

  const profileService = ProfileService.layer.pipe(
    Layer.provide(Layer.merge(repositories, userStores)),
  );

  const sessionService = Session.layer.pipe(
    Layer.provide(
      Layer.mergeAll(Accounts.layer, Sessions.layer).pipe(
        Layer.provide(platform),
      ),
    ),
  );

  const meServices = Layer.mergeAll(profileService, sessionService, userStores);

  /**
   * The public-profile flag for one audience. Flagship is evaluated in a
   * request-scoped service, so every call gets a fresh answer and the same
   * targeting rules as the page. Without a binding it falls back to the
   * documented default, which is off.
   */
  const publicProfilesEnabled = async (targetingKey: string): Promise<boolean> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const flags = yield* Flags;

        return yield* flags.isEnabled("feature-public-profiles");
      }).pipe(Effect.provide(Flags.layer(env, targetingKey))),
    );

  const resolvePublic = async (
    username: string,
  ): Promise<PublicProfileResolution> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const profiles = yield* ProfileService;

        return yield* profiles.resolvePublic(username);
      }).pipe(Effect.provide(profileService)),
    );

  const meCard = async (request: Request): Promise<MeCardOutcome> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* Session;
        const resolved = yield* session.resolve(request);

        if (resolved === null) return { _tag: "unauthorized" } as const;

        const profiles = yield* ProfileService;
        const settings = yield* profiles.get(resolved.account.id);
        const stores = yield* UserStores;

        const summary = yield* Effect.tryPromise({
          try: () =>
            stores
              .forAccount(resolved.account.id)
              .publicSummary(settings.period),
          catch: cardFailure,
        });

        const card: UserCard = {
          displayName: resolved.account.displayName,
          username: settings.username,
          period: settings.period,
          totals: settings.showTotals
            ? {
                listens: summary.listens,
                listeningMs: summary.listeningMs,
                artists: summary.artists,
                streak: summary.streak.current,
              }
            : null,
          topArtists: settings.showTopArtists ? summary.topArtists : null,
        };

        return {
          _tag: "card",
          card,
          targetingKey: resolved.account.id,
        } as const;
      }).pipe(Effect.provide(meServices)),
    );

  const host = new URL(siteUrl).host;

  return createOgRoutes({
    siteVersion: ogCardVersion,
    host,
    publicProfilesEnabled,
    resolvePublic,
    meCard,
    renderSiteCard: () => renderPng(siteCardNode(host)),
    renderUserCard: (card) => renderPng(userCardNode(card)),
  });
};
