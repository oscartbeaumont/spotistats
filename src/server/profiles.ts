import { Context, Effect, Layer } from "effect";

import {
  UpstreamError,
  type ProfileView,
  type PublicProfile as PublicProfileData,
  type PublicProfileTotals as PublicProfileTotalsData,
  type UsernameAvailability,
} from "~/api";
import {
  normalizeUsername,
  redirectHoldMs,
  renameCooldownMs,
  validateUsername,
  type UsernameReason,
} from "~/lib/usernames";

import { sha256Hex } from "./crypto";
import { Accounts } from "./db/accounts";
import {
  Profiles as ProfilesRepo,
  type Profile,
  type ProfileSettings,
} from "./db/profiles";
import { Usernames } from "./db/usernames";
import { UserStores } from "./userStore/client";

/**
 * Profiles and usernames (ARCHITECTURE §11).
 *
 * The D1 repositories own the rows; this service owns the rules around them:
 * the weekly rename cooldown, the 30-day redirect and hold, and what a public
 * page is allowed to say. Keeping the rules here means the API, the SSR page
 * and the nightly sweep all reach the same answer.
 */

/** Profile settings plus the account name the same form saves. */
export type ProfileUpdate = ProfileSettings & {
  readonly displayName?: string;
};

/** The result of claiming or changing a name; every outcome is expected. */
export type ClaimUsernameResult =
  | {
      readonly _tag: "claimed";
      readonly profile: ProfileView;
      readonly username: string;
    }
  | { readonly _tag: "invalid"; readonly reason: UsernameReason }
  | { readonly _tag: "taken" }
  | { readonly _tag: "cooldown"; readonly retryAt: number };

/** Totals a public profile may show, or nothing at all. */
export type PublicProfileTotals = PublicProfileTotalsData;

/**
 * What `/@name` may render. Each setting the owner turned off is `null` here,
 * not merely unrendered: a hidden section's data never leaves this module.
 *
 * The shape lives in the shared contract because the page is server-rendered
 * and the browser hydrates it from the embedded document.
 */
export type PublicProfileView = PublicProfileData;

/** One enabled period's published numbers. */
type PublicProfilePeriodView = PublicProfileView["summaries"][number];

export type PublicProfileResolution =
  | { readonly _tag: "profile"; readonly view: PublicProfileView }
  | { readonly _tag: "redirect"; readonly to: string }
  | { readonly _tag: "not-found" };

/** `/@name`, the public profile's own path. */
export const publicProfilePath = (username: string): string => `/@${username}`;

/**
 * The name a public profile path asks for, or null when the path is not one.
 *
 * Only `/@name` and `/@name/` qualify: the OG route and deeper paths belong to
 * other handlers, and an empty or unreadable name is not a lookup.
 */
export const parsePublicProfilePath = (path: string): string | null => {
  const match = /^\/@([^/]+)\/?$/.exec(path);

  if (match?.[1] === undefined) return null;

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

/**
 * Caching for the public page (ARCHITECTURE §11): nearly live, but rarely
 * rendered. A missing or private profile is never cached, so a name that goes
 * private disappears rather than lingering in a CDN.
 */
export const publicProfileCacheControl =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";

export const publicProfileMissCacheControl = "no-store";

/** A former name redirects permanently to the account's current one. */
export const publicProfileRedirectStatus = 301;

/**
 * The `Cache-Control` the SSR page must send for this resolution. A redirect
 * is cacheable like the page it points at; a miss never is.
 */
export const publicProfileCacheHeader = (
  resolution: PublicProfileResolution,
): string =>
  resolution._tag === "not-found"
    ? publicProfileMissCacheControl
    : publicProfileCacheControl;

/** What the SSR page needs to answer `GET /@:name` before it renders. */
export interface PublicProfileResponse {
  readonly status: 200 | 301 | 404;
  readonly headers: Readonly<Record<string, string>>;
  /** The page's data; only a 200 has one. */
  readonly view: PublicProfileView | null;
}

/**
 * The whole HTTP outcome of a public profile lookup: the status, the redirect
 * target and the cache header travel together so a page cannot answer 200 with
 * a miss's `no-store` or forget the `Location`.
 */
export const publicProfileResponse = (
  resolution: PublicProfileResolution,
): PublicProfileResponse => {
  const headers = {
    "cache-control": publicProfileCacheHeader(resolution),
  } satisfies Record<string, string>;

  switch (resolution._tag) {
    case "profile":
      return { status: 200, headers, view: resolution.view };
    case "redirect":
      return {
        status: 301,
        headers: { ...headers, location: publicProfilePath(resolution.to) },
        view: null,
      };
    case "not-found":
      return { status: 404, headers, view: null };
  }
};

/**
 * The page request's answer, in the shape the middleware dispatches on.
 *
 * A view and a miss both render the app (the miss renders the 404 page), so
 * they differ only by the status and the cache header; a redirect never
 * reaches the render at all. Keeping the three cases in one function stops the
 * page, the header and the status from disagreeing.
 */
export type PublicProfilePageOutcome =
  | {
      readonly _tag: "view";
      readonly view: PublicProfileView;
      readonly cacheControl: string;
    }
  | {
      readonly _tag: "redirect";
      readonly location: string;
      readonly cacheControl: string;
    }
  | { readonly _tag: "miss"; readonly cacheControl: string };

export const publicProfilePage = (
  resolution: PublicProfileResolution,
): PublicProfilePageOutcome => {
  switch (resolution._tag) {
    case "profile":
      return {
        _tag: "view",
        view: resolution.view,
        cacheControl: publicProfileCacheHeader(resolution),
      };
    case "redirect":
      return {
        _tag: "redirect",
        location: publicProfilePath(resolution.to),
        cacheControl: publicProfileCacheHeader(resolution),
      };
    case "not-found":
      return {
        _tag: "miss",
        cacheControl: publicProfileCacheHeader(resolution),
      };
  }
};

/**
 * How often the summary version may be recomputed. The page itself is cached
 * for minutes; the OG image should not be re-rendered on every request just
 * because a listen landed.
 */
export const summaryVersionTtlMs = 60 * 60 * 1000;

/** The stored value is the hash plus when it was computed; dots cannot clash. */
export const parseSummaryVersion = (
  value: string,
): {
  readonly hash: string;
  readonly version: string;
  readonly computedAt: number;
} | null => {
  const match = /^([0-9a-f]{64})\.([0-9a-z]+)$/.exec(value);

  if (match?.[1] === undefined || match[2] === undefined) return null;

  const computedAt = Number.parseInt(match[2], 36);

  return Number.isSafeInteger(computedAt) && computedAt > 0
    ? { hash: match[1], version: value, computedAt }
    : null;
};

const storeFailure =
  (message: string) =>
  (cause: unknown): UpstreamError => {
    // The cause stays in the Worker log: a Durable Object rejection can carry
    // internal ids or SQL text that must not reach the browser.
    console.error(message, cause);

    return new UpstreamError({
      service: "user-store",
      message,
      status: null,
    });
  };

/** Awaits one Durable Object RPC call and maps a transport failure to a 502. */
const read = <A>(
  run: () => PromiseLike<A>,
  message: string,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({ try: async () => run(), catch: storeFailure(message) });

/** The profile row vanished between two statements: a bug, not user input. */
const missingProfile = () =>
  new UpstreamError({
    service: "database",
    message: "Failed to read the profile after writing it",
    status: null,
  });

const viewOf = (profile: Profile, at: number): ProfileView => {
  const renameAt =
    profile.username !== null && profile.lastRenamedAt !== null
      ? profile.lastRenamedAt + renameCooldownMs
      : null;

  return {
    username: profile.username,
    isPublic: profile.isPublic,
    showTotals: profile.showTotals,
    showTopArtists: profile.showTopArtists,
    showTopTracks: profile.showTopTracks,
    avatarService: profile.avatarService,
    period: profile.period,
    periods: profile.periods,
    marketingEmails: profile.marketingEmails,
    contactEmail: profile.contactEmail,
    contactEmailVerified: profile.contactEmailVerified,
    nextRenameAt: renameAt !== null && renameAt > at ? renameAt : null,
  };
};

const make = (now: () => number) =>
  Effect.gen(function* () {
    const profiles = yield* ProfilesRepo;
    const usernames = yield* Usernames;
    const stores = yield* UserStores;
    const accounts = yield* Accounts;

    const get = (accountId: string) =>
      Effect.gen(function* () {
        const at = now();

        return viewOf(yield* profiles.ensure(accountId, at), at);
      });

    const update = (accountId: string, settings: ProfileUpdate) =>
      Effect.gen(function* () {
        const at = now();

        yield* profiles.ensure(accountId, at);

        if (settings.displayName !== undefined) {
          yield* accounts.setDisplayName(accountId, settings.displayName, at);
        }

        const updated = yield* profiles.update(accountId, settings, at);

        if (updated === null) return yield* missingProfile();

        // The header avatar follows the public choice. A failure here must not
        // undo the setting; the page itself already resolved correctly.
        if (settings.avatarService !== undefined) {
          yield* profiles
            .mirrorAvatarToAccount(accountId, settings.avatarService, at)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `Failed to mirror the avatar onto the account: ${String(cause)}`,
                ).pipe(Effect.as(false)),
              ),
            );
        }

        return viewOf(updated, at);
      });

    /**
     * Whether a name could be claimed right now. The format rules answer
     * first, so a reserved name never costs a database read.
     */
    const availability = (
      raw: string,
    ): Effect.Effect<UsernameAvailability, UpstreamError> =>
      Effect.gen(function* () {
        const name = normalizeUsername(raw);
        const validation = validateUsername(name);

        if (validation !== "ok") {
          return { available: false, reason: validation.reason };
        }

        return {
          available: yield* usernames.isAvailable(name, now()),
          reason: null,
        };
      });

    /**
     * Claims a name for the first time or renames to another one.
     *
     * The free name and the rename take different paths in D1, but the checks
     * in front of them are the same, so a name is refused for one reason
     * whichever path the account is on. A rename leaves the old name
     * redirecting for 30 days; a first claim has nothing to leave behind.
     */
    const claimUsername = (
      accountId: string,
      raw: string,
    ): Effect.Effect<ClaimUsernameResult, UpstreamError> =>
      Effect.gen(function* () {
        const name = normalizeUsername(raw);
        const validation = validateUsername(name);

        if (validation !== "ok") {
          return { _tag: "invalid", reason: validation.reason } as const;
        }

        const at = now();
        const current = yield* profiles.ensure(accountId, at);

        // The profile row and the name row are written separately, so a crash
        // between them can leave one without the other. The name table is the
        // authority: adopt what it holds instead of tripping the one-active-name
        // index with a second claim.
        const held =
          current.username === null
            ? yield* usernames.byAccount(accountId)
            : null;

        if (held !== null) yield* profiles.setUsername(accountId, held.name, at);

        const username = current.username ?? held?.name ?? null;

        // Asking for the name you already hold is a no-op, not a rename: it
        // must not start the cooldown or redirect your current name.
        if (username === name) {
          const active = yield* usernames.byName(name);

          if (active?.status === "active" && active.accountId === accountId) {
            return {
              _tag: "claimed",
              profile: viewOf({ ...current, username }, at),
              username: name,
            } as const;
          }
        }

        if (username !== null && current.lastRenamedAt !== null) {
          const renameAt = current.lastRenamedAt + renameCooldownMs;

          if (at < renameAt) return { _tag: "cooldown", retryAt: renameAt };
        }

        // Check first so a name another account holds is a 409 rather than
        // reaching a statement that would write nothing.
        if (!(yield* usernames.isAvailable(name, at))) {
          return { _tag: "taken" } as const;
        }

        const finish = Effect.gen(function* () {
          const profile = yield* profiles.byAccount(accountId);

          if (profile === null) return yield* missingProfile();

          return {
            _tag: "claimed",
            profile: viewOf(profile, at),
            username: name,
          } as const;
        });

        if (username === null) {
          const claimed = yield* usernames.claim(name, accountId, at);

          if (claimed === null) return { _tag: "taken" } as const;

          yield* profiles.setUsername(accountId, name, at);

          return yield* finish;
        }

        const renamed = yield* usernames.rename(
          accountId,
          name,
          at,
          at + redirectHoldMs,
        );

        if (renamed._tag === "taken") return { _tag: "taken" } as const;

        // `no-name` means the profile and the name table disagree; claiming
        // repairs the pair instead of failing a rename the user asked for.
        if (renamed._tag === "no-name") {
          const claimed = yield* usernames.claim(name, accountId, at);

          if (claimed === null) return { _tag: "taken" } as const;

          yield* profiles.setUsername(accountId, name, at);

          return yield* finish;
        }

        yield* profiles.markRenamed(accountId, name, at);

        return yield* finish;
      });

    /**
     * Releases the account's active name as a 30-day held name, just like a
     * rename or deletion, then clears the profile's name and makes it private.
     * The account, its history and its connections are untouched. Calling it
     * with no name is the same no-op the settings screen needs after a retry.
     */
    const unsetUsername = (
      accountId: string,
    ): Effect.Effect<ProfileView, UpstreamError> =>
      Effect.gen(function* () {
        const at = now();

        // The row may not exist yet if someone unset before ever viewing the
        // settings; creating it keeps the result shape stable.
        yield* profiles.ensure(accountId, at);

        const current = yield* usernames.byAccount(accountId);

        if (current !== null) {
          yield* usernames.release(current.name, at + redirectHoldMs);
        }

        // `setUsername(null)` also clears the legacy `is_public` column.
        yield* profiles.setUsername(accountId, null, at);

        const profile = yield* profiles.byAccount(accountId);

        if (profile === null) return yield* missingProfile();

        return viewOf(profile, at);
      });

    /**
     * Frees an account's name after deletion. It stays held for 30 days so a
     * new owner cannot inherit links and mentions aimed at the old one.
     */
    const releaseName = (accountId: string) =>
      Effect.gen(function* () {
        const at = now();
        const current = yield* usernames.byAccount(accountId);

        if (current !== null) {
          yield* usernames.release(current.name, at + redirectHoldMs);
        }

        yield* profiles.setUsername(accountId, null, at);
      });

    /**
     * Forgets the cached public card, for a change that empties or rewrites it
     * outside the settings form (clearing history, for example). The next page
     * render recomputes the summary instead of reusing an old hash.
     */
    const clearSummaryVersion = (accountId: string) =>
      profiles.clearSummaryVersion(accountId, now()).pipe(Effect.asVoid);

    /**
     * The nightly sweep; returns how many names became free again. It is an
     * Effect rather than a function so the clock is read when the cron runs,
     * not when the service is built.
     */
    const releaseExpired = Effect.suspend(() => usernames.releaseExpired(now()));

    /**
     * The public page's data, or the redirect or 404 it resolves to.
     *
     * An active name is public: `is_public` is kept for older readers but no
     * longer gates this lookup. A name that is unknown, held or deleted is
     * still indistinguishable from one that never existed (ARCHITECTURE §11).
     */
    const resolvePublic = (
      raw: string,
    ): Effect.Effect<PublicProfileResolution, UpstreamError> =>
      Effect.gen(function* () {
        const name = normalizeUsername(raw);

        if (name.length === 0) return { _tag: "not-found" } as const;

        const page = yield* profiles.byUsername(name);

        if (page === null) return { _tag: "not-found" } as const;

        if (page.username.status === "redirect") {
          return page.username.redirectTo === null
            ? ({ _tag: "not-found" } as const)
            : ({ _tag: "redirect", to: page.username.redirectTo } as const);
        }

        const at = now();
        const periods =
          page.profile.periods.length > 0
            ? page.profile.periods
            : [page.profile.period];
        const store = stores.forAccount(page.profile.accountId);

        const summaries = yield* Effect.forEach(
          periods,
          (period) =>
            read(
              () => store.publicSummary(period),
              "Failed to read the public summary",
            ).pipe(
              Effect.map(
                (summary): PublicProfilePeriodView => ({
                  period,
                  totals: page.profile.showTotals
                    ? {
                        listens: summary.listens,
                        listeningMs: summary.listeningMs,
                        artists: summary.artists,
                        streak: summary.streak,
                      }
                    : null,
                  topArtists: page.profile.showTopArtists
                    ? summary.topArtists
                    : null,
                  topTracks: page.profile.showTopTracks
                    ? summary.topTracks
                    : null,
                }),
              ),
            ),
          { concurrency: 1 },
        );

        // The first enabled period is the default older readers and share
        // cards use; `summaries` carries every period for the viewer.
        const first = summaries[0];

        const view = {
          username: name,
          displayName: page.account.displayName,
          // The repository resolved this from the selected identity; a
          // profile without a choice (or without that identity's picture)
          // gets null, which the page renders as generated initials.
          avatarUrl: page.account.avatarUrl,
          period: first?.period ?? page.profile.period,
          periods,
          totals: first?.totals ?? null,
          topArtists: first?.topArtists ?? null,
          topTracks: first?.topTracks ?? null,
          summaries,
        };

        const stored =
          page.profile.summaryVersion === null
            ? null
            : parseSummaryVersion(page.profile.summaryVersion);

        let summaryVersion: string;
        /**
         * The moment the numbers were last read. It comes from the stored
         * version when that is reused, so "updated 2 minutes ago" counts from
         * the read, not from this page render.
         */
        let updatedAt: number;

        if (stored !== null && at - stored.computedAt < summaryVersionTtlMs) {
          summaryVersion = stored.version;
          updatedAt = stored.computedAt;
        } else {
          const hash = yield* sha256Hex(JSON.stringify(view)).pipe(
            Effect.tapError((error) =>
              Effect.logWarning(
                `Could not hash the public profile: ${error.message}`,
              ),
            ),
            Effect.mapError(
              () =>
                new UpstreamError({
                  service: "crypto",
                  message: "Could not prepare the public profile.",
                  status: null,
                }),
            ),
          );

          summaryVersion = `${hash}.${at.toString(36)}`;
          updatedAt = at;

          yield* profiles.setSummaryVersion(
            page.profile.accountId,
            summaryVersion,
            at,
          );
        }

        // `updatedAt` is deliberately outside the hash: it changes hourly,
        // and the share card's URL must only change when the card would.
        return {
          _tag: "profile",
          view: { ...view, summaryVersion, updatedAt },
        } as const;
      });

    return {
      get,
      update,
      availability,
      claimUsername,
      unsetUsername,
      clearSummaryVersion,
      releaseName,
      releaseExpired,
      resolvePublic,
    };
  });

export interface ProfileServiceShape {
  readonly get: (accountId: string) => Effect.Effect<ProfileView, UpstreamError>;
  readonly update: (
    accountId: string,
    settings: ProfileUpdate,
  ) => Effect.Effect<ProfileView, UpstreamError>;
  readonly availability: (
    name: string,
  ) => Effect.Effect<UsernameAvailability, UpstreamError>;
  readonly claimUsername: (
    accountId: string,
    name: string,
  ) => Effect.Effect<ClaimUsernameResult, UpstreamError>;
  /** Releases the name as a 30-day hold; the account and history stay. */
  readonly unsetUsername: (
    accountId: string,
  ) => Effect.Effect<ProfileView, UpstreamError>;
  /** Drops the stored public summary so the next render recomputes it. */
  readonly clearSummaryVersion: (
    accountId: string,
  ) => Effect.Effect<void, UpstreamError>;
  readonly releaseName: (accountId: string) => Effect.Effect<void, UpstreamError>;
  readonly releaseExpired: Effect.Effect<number, UpstreamError>;
  readonly resolvePublic: (
    name: string,
  ) => Effect.Effect<PublicProfileResolution, UpstreamError>;
}

/**
 * The service is named `ProfileService` because `Profiles` is the D1
 * repository (T03) this builds on.
 */
export class ProfileService extends Context.Service<
  ProfileService,
  ProfileServiceShape
>()("spotistats/Profiles") {
  static readonly make = make;

  static readonly layer = Layer.effect(this, this.make(() => Date.now()));

  /** A layer with an injectable clock, so cooldowns and holds are testable. */
  static readonly layerWithClock = (now: () => number) =>
    Layer.effect(this, this.make(now));
}