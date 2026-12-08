import { Predicate } from "effect";

import { safeReturnTo } from "~/client/scopes";
import { errorMessage } from "~/lib/errors";

/**
 * The two-step Apple Music connection (T28, ARCHITECTURE §5).
 *
 * Sign in with Apple proves who the person is and creates the identity.
 * MusicKit then mints a Music User Token, which is what lets Spotistats read
 * (and, with the token, write) the library. Both steps are required, so the
 * component that draws them needs to know which one is still missing.
 */

export const appleService = "apple-music" as const;

/** Which of the two steps the person still has to do. */
export type AppleConnectStage = "sign-in" | "authorise" | "connected";

export interface AppleConnectFacts {
  /** Whether a session cookie resolved (the OAuth intent differs). */
  readonly signedIn: boolean;
  /** Whether the Apple Music identity is already linked to the account. */
  readonly linked: boolean;
  /** Whether its Music User Token is stored (the MusicKit step succeeded). */
  readonly musicKitAuthorised: boolean;
}

/**
 * Sign in with Apple first, MusicKit second, then nothing.
 *
 * A linked identity without a Music User Token is the state after the OAuth
 * callback: the person is known, but Apple Music answers 401 until MusicKit
 * authorises it.
 */
export function appleConnectStage(facts: AppleConnectFacts): AppleConnectStage {
  if (!facts.linked) return "sign-in";
  if (!facts.musicKitAuthorised) return "authorise";

  return "connected";
}

/**
 * The auth start route for step one.
 *
 * Sign-in is used when there is no account yet; otherwise this links Apple
 * Music to the signed-in account. The return path comes back here so the
 * MusicKit step can run with a session.
 */
export function appleOAuthHref(
  signedIn: boolean,
  returnTo: string,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const query = new URLSearchParams({
    intent: signedIn ? "link" : "signin",
    access: "read",
    return: safeReturnTo(returnTo),
    tz: timezone,
  });

  return "/api/auth/" + appleService + "/start?" + query.toString();
}

/**
 * Why the subscription matters, worded the same wherever the step appears.
 *
 * Apple allows an Apple ID without a subscription to authorise MusicKit, but
 * the library and history calls then fail. Saying so before the consent screen
 * saves a confusing round trip.
 */
export const appleSubscriptionNote =
  "Sign in with Apple proves it is you. Authorising Apple Music lets Spotistats read your library and history, and needs an Apple Music subscription. Without one you can still sign in, but Apple returns no music.";

/** The title and action for each stage, so the two screens agree. */
export function appleStageCopy(stage: AppleConnectStage) {
  switch (stage) {
    case "sign-in":
      return { title: "Sign in with Apple", action: "Continue with Apple" };
    case "authorise":
      return {
        title: "Authorise Apple Music",
        action: "Open Apple Music",
      };
    case "connected":
      return { title: "Apple Music is connected", action: "Connected" };
  }
}

/**
 * The one line that explains a failed step without exposing an internal error.
 *
 * MusicKit fails in three ways a person can act on: the script did not load,
 * they dismissed Apple's sheet, or the Worker could not store the token.
 */
export function appleFailureMessage(error: unknown): string {
  if (Predicate.isTagged(error, "MusicKitLoadError")) {
    return "Apple Music's player could not load. Check your connection and try again.";
  }

  if (Predicate.isTagged(error, "AppleMusicAuthorizeError")) {
    return "Apple Music authorisation was cancelled. Nothing changed.";
  }

  if (Predicate.isTagged(error, "AppleMusicConnectError")) {
    return "Spotistats could not save the Apple Music permission. Try again.";
  }

  return "Apple Music could not be connected: " + errorMessage(error);
}
