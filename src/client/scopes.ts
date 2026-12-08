import type { ServiceId, SessionIdentity } from "~/api";

import { readSessionSnapshot } from "./session";

/**
 * The incremental write consent (T28, ARCHITECTURE §5 and §6.3).
 *
 * Sign-in asks for read scopes only. The first time a transfer or restore
 * needs to write into a service, the UI sends the person back through the
 * provider's consent screen with `intent=scopes&access=write`, and the
 * callback records the wider set on the identity. This module decides whether
 * that trip is needed and builds the URL.
 */

/**
 * The scopes each provider needs before Spotistats may write into it.
 *
 * These must match the server's `auth.scopes.write` sets; the client cannot
 * import those modules because they hold the Worker's credentials. Apple
 * Music and SoundCloud are empty on purpose: MusicKit's Music User Token and
 * SoundCloud's user token carry write access without OAuth scopes, so a
 * connected identity is already usable. Spotify asks for every write scope at
 * once (it grants all or nothing), which is why the whole set is required.
 */
export const writeScopes: Record<ServiceId, readonly string[]> = {
  spotify: [
    "playlist-modify-private",
    "playlist-modify-public",
    "user-library-modify",
    "user-follow-modify",
    "ugc-image-upload",
  ],
  "apple-music": [],
  "youtube-music": ["https://www.googleapis.com/auth/youtube"],
  lastfm: ["write"],
  soundcloud: [],
};

/** A connection's scopes, split on the spaces the callback stores. */
export function grantedScopes(scopes: string): ReadonlySet<string> {
  return new Set(scopes.split(" ").filter((scope) => scope !== ""));
}

/** The write scopes this identity is missing; empty when it may write. */
export function missingWriteScopes(
  service: ServiceId,
  scopes: string,
): readonly string[] {
  const granted = grantedScopes(scopes);

  return writeScopes[service].filter((scope) => !granted.has(scope));
}

/** What `ensureWriteScopes` decided, without performing the navigation. */
export type WriteScopeStatus = "ready" | "missing" | "upgrade";

/**
 * Whether this service may be written to, needs re-consent, or is not linked.
 *
 * `identity` is the connection for that service, or undefined when there is
 * none: a transfer target has to be connected before its scopes matter.
 */
export function writeScopeStatus(
  service: ServiceId,
  identity: Pick<SessionIdentity, "service" | "scopes"> | undefined,
): WriteScopeStatus {
  if (identity === undefined || identity.service !== service) return "missing";

  return missingWriteScopes(service, identity.scopes).length === 0
    ? "ready"
    : "upgrade";
}

/** A safe relative return path; an absolute one would leave the app. */
export function safeReturnTo(returnTo: string): string {
  return returnTo.startsWith("/") && !returnTo.startsWith("//")
    ? returnTo
    : "/";
}

/**
 * The OAuth start URL that asks for write access and comes back to `returnTo`.
 *
 * The timezone rides along so the callback can set it on a new account; on a
 * scope upgrade it is ignored, but the start route accepts it either way.
 */
export function scopeUpgradeHref(
  service: ServiceId,
  returnTo: string,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const query = new URLSearchParams({
    intent: "scopes",
    access: "write",
    return: safeReturnTo(returnTo),
    tz: timezone,
  });

  return `/api/auth/${service}/start?${query.toString()}`;
}

export interface EnsureWriteScopeOptions {
  /** The signed-in connections; defaults to the server's session snapshot. */
  readonly identities?: readonly Pick<SessionIdentity, "service" | "scopes">[];
  /** How to leave the page; defaults to a full navigation for the OAuth hop. */
  readonly navigate?: (href: string) => void;
  readonly timezone?: string;
}

/** What the caller should do next: carry on, ask them to connect, or wait. */
export type EnsureWriteScopeResult = "ready" | "missing" | "redirecting";

/**
 * Ensures Spotistats may write to `service`, redirecting through the
 * provider's write consent when the current identity lacks those scopes.
 *
 * A full navigation is deliberate: the auth route answers with a 302 to the
 * provider, which the client router cannot follow.
 */
export function ensureWriteScopes(
  service: ServiceId,
  returnTo: string,
  options: EnsureWriteScopeOptions = {},
): EnsureWriteScopeResult {
  const identities =
    options.identities ?? readSessionSnapshot()?.identities ?? [];
  const identity = identities.find((value) => value.service === service);
  const status = writeScopeStatus(service, identity);

  if (status === "ready") return "ready";
  if (status === "missing") return "missing";

  const href = scopeUpgradeHref(service, returnTo, options.timezone);

  if (options.navigate !== undefined) {
    options.navigate(href);

    return "redirecting";
  }

  if (typeof window !== "undefined") {
    window.location.assign(href);
  }

  return "redirecting";
}
