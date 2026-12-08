import { initAnalytics, identifyUser } from "./analytics";
import { installChunkRecovery } from "./chunkRecovery";
import { setUnauthorizedHandler } from "./api";
import { clearLegacySession, type SessionStore } from "./session";

/**
 * Client boot.
 *
 * Runs once after hydration: starts analytics, clears the pre-redesign
 * `localStorage` session, and connects the API client's 401 answer to the
 * session store. The session itself is already known: the server rendered it
 * into the page, so there is no request to wait for before the first paint.
 */
export function bootstrapClient(session: SessionStore): void {
  initAnalytics();

  clearLegacySession(window.localStorage, window.sessionStorage);
  setUnauthorizedHandler(() => session.clear());

  const state = session.state();

  // Identify from the server-rendered account so analytics sees the signed-in
  // person on any route, not only after visiting Settings.
  if (state.status === "signed-in") {
    identifyUser(state.data.account.id, {
      username: state.data.account.displayName,
    });
  }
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
