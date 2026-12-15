import { createSignal } from "solid-js";

import { signInPath } from "~/lib/routes";
import { takeLoginAttempt } from "~/lib/signin";
import { capture, identifyUser, initAnalytics } from "./analytics";
import { installChunkRecovery } from "./chunkRecovery";
import { setUnauthorizedHandler } from "./api";
import {
  clearLegacySession,
  reloginNoticeKey,
  type SessionStore,
} from "./session";

/**
 * Client boot.
 *
 * Runs once after hydration: starts analytics, clears the pre-redesign
 * `localStorage` session, and connects the API client's 401 answer to the
 * session store. The session itself is already known: the server rendered it
 * into the page, so there is no request to wait for before the first paint.
 */
const [sessionExpired, setSessionExpired] = createSignal(false);

/**
 * Whether the session ended under the page (a 401 mid-session). The layout
 * reads this to keep the landing page from standing in for the vanished
 * Overview, and to send the browser to sign-in with the relogin notice.
 */
export { sessionExpired };

/** The sign-in screen owns the notice once it is showing it. */
export function clearSessionExpired(): void {
  setSessionExpired(false);
}

/**
 * Where an expired session lands: the sign-in screen, remembering the page to
 * return to and asking it to show the relogin notice. Kept pure so the URL is
 * testable without a browser.
 */
export function expiredSignInPath(pathname: string, search = ""): string {
  return `${signInPath(`${pathname}${search}`)}&error=relogin`;
}

export function bootstrapClient(session: SessionStore): void {
  initAnalytics();

  clearLegacySession(window.localStorage, window.sessionStorage);

  // A request answered 401 after the page had a session. Do this once however
  // many requests were in flight: the first one records the expiry and clears
  // the store; the rest are noise.
  let handledExpiry = false;

  setUnauthorizedHandler(() => {
    if (handledExpiry) return;

    handledExpiry = true;

    try {
      // The sign-in screen reads the same key as the legacy-cleared notice, so
      // a reload of /signin without the query still explains itself.
      window.sessionStorage.setItem(reloginNoticeKey, "1");
    } catch {
      // A blocked store only loses the notice; the URL carries it too.
    }

    setSessionExpired(true);
    session.clear();
  });

  const state = session.state();

  // Identify from the server-rendered account so analytics sees the signed-in
  // person on any route, not only after visiting Settings.
  if (state.status === "signed-in") {
    identifyUser(state.data.account.id, {
      username: state.data.account.displayName,
    });

    if (takeLoginAttempt(window.sessionStorage)) {
      capture("login_succeeded", {});
    }
  }
}

// iOS Safari only applies `:active` to an element once the document has a
// touch listener, and the press feedback on buttons and tiles (motion.css)
// relies on it. One inert, passive listener is enough: it never handles the
// touch or delays the scroll. Guarded because this module is also evaluated
// during the server render.
if (typeof window !== "undefined") {
  document.addEventListener("touchstart", () => {}, { passive: true });
}

// Register as early as possible: a lazy route chunk can fail during the first
// render, before `bootstrapClient` runs. Guarded because this module is also
// evaluated during the server render.
if (typeof window !== "undefined") {
  try {
    installChunkRecovery(window, window.sessionStorage);
  } catch {
    // Blocked storage must not stop the app from booting.
  }
}
