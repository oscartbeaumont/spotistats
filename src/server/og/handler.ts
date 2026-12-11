import { Effect, Layer } from "effect";

import { UpstreamError } from "~/api";
import { ogCardVersion, siteUrl } from "~/lib/seo";

import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Profiles as ProfilesRepo } from "../db/profiles";
import { Sessions } from "../db/sessions";
import { Usernames } from "../db/usernames";
import { CloudflareEnvLive, type Env } from "../env";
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

/** Avatars are small; anything larger is not a profile picture. */
const maxAvatarBytes = 512 * 1024;

/**
 * A Satori card only draws inline images, so a remote avatar is fetched and
 * base64-encoded here. Any failure returns null, which keeps the initials:
 * a slow or broken avatar must never fail the card.
 */
const inlineAvatar = async (url: string): Promise<string | null> => {
  try {
    const response = await fetch(url);
    const type = response.headers.get("content-type") ?? "";

    if (!response.ok || !type.startsWith("image/")) return null;

    const bytes = new Uint8Array(await response.arrayBuffer());

    if (bytes.byteLength === 0 || bytes.byteLength > maxAvatarBytes) return null;

    let binary = "";

    for (const byte of bytes) binary += String.fromCharCode(byte);

    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
};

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
          avatarUrl: resolved.account.avatarUrl,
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

        return { _tag: "card", card } as const;
      }).pipe(Effect.provide(meServices)),
    );

  const host = new URL(siteUrl).host;

  return createOgRoutes({
    siteVersion: ogCardVersion,
    host,
    inlineAvatar,
    resolvePublic,
    meCard,
    renderSiteCard: () => renderPng(siteCardNode(host)),
    renderUserCard: (card) => renderPng(userCardNode(card)),
  });
};
