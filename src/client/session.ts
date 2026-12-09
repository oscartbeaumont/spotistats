import { getRequestEvent } from "@solidjs/web";
import { Option, Schema } from "effect";
import { createContext, createSignal, useContext } from "solid-js";

import { SessionResponse } from "~/api";

/**
 * The signed-in person, shared by the whole app.
 *
 * The server resolves the session cookie while it renders the page (the
 * middleware puts the answer on the request's `locals`), and the same snapshot
 * is embedded in the document for the browser to adopt. The first client render
 * therefore already knows who is signed in: the landing page never flashes the
 * overview, and the overview never flashes the landing page.
 */

export type SessionSnapshot = SessionResponse;

/** The embedded snapshot's element id; the document writes it, the client reads it. */
export const sessionElementId = "ss-session";

/** Where the relogin notice is remembered until the tab closes. */
export const reloginNoticeKey = "ss-relogin-notice";

const decodeSnapshot = Schema.decodeUnknownOption(SessionResponse);

/** Reads the SSR snapshot from the request event (server) or the document (browser). */
export function readSessionSnapshot(): SessionSnapshot | null {
  if (typeof window === "undefined") {
    // The middleware resolves the session before the page render and hangs it
    // on the request's locals. A page rendered without middleware (a test, the
    // design gallery) has no locals, and is signed out.
    try {
      return Option.getOrNull(decodeSnapshot(getRequestEvent()?.locals["session"]));
    } catch {
      return null;
    }
  }

  const element = document.getElementById(sessionElementId);

  if (element === null) return null;

  try {
    return Option.getOrNull(decodeSnapshot(JSON.parse(element.textContent ?? "null")));
  } catch {
    // A truncated or edited script must not break hydration; signed out is the
    // safe reading, and the first API call will correct it.
    return null;
  }
}

/** The two Unicode line breaks JSON accepts but HTML parsers may not. */
const templateSeparator = "\u2028";
const paragraphSeparator = "\u2029";

/**
 * Serializes a snapshot for the document.
 *
 * `<` is escaped so an account name containing `</script>` cannot close the
 * element, and the two Unicode line separators are escaped because JSON.parse
 * accepts them but HTML parsers may not.
 */
export function serializeSession(snapshot: SessionSnapshot | null): string {
  return JSON.stringify(snapshot)
    .replaceAll("<", String.raw`\u003c`)
    .replaceAll(templateSeparator, String.raw`\u2028`)
    .replaceAll(paragraphSeparator, String.raw`\u2029`);
}

export type SessionState =
  | { readonly status: "signed-out" }
  | { readonly status: "signed-in"; readonly data: SessionSnapshot };

export interface SessionStore {
  /** The app-wide session state; read it in JSX to follow changes. */
  readonly state: () => SessionState;
  /** Adopts a fresh `GET /api/session` answer. */
  set(data: SessionSnapshot): void;
  /** Marks the browser signed out after a 401 or a logout. */
  clear(): void;
  readonly signedIn: () => boolean;
}

export function createSessionStore(initial: SessionSnapshot | null): SessionStore {
  const [state, setState] = createSignal<SessionState>(
    initial === null
      ? { status: "signed-out" }
      : { status: "signed-in", data: initial },
  );

  return {
    state,
    set: (data) => setState({ status: "signed-in", data }),
    clear: () => setState({ status: "signed-out" }),
    signedIn: () => state().status === "signed-in",
  };
}

export const SessionContext = createContext<SessionStore>();

/** The session of the page being rendered. */
export const useSession = (): SessionStore => useContext(SessionContext);

/**
 * Clears the pre-redesign Spotify session (ARCHITECTURE §5).
 *
 * The old app kept an access token in `localStorage`; the rebuilt app never
 * reads it. Leaving it behind would let a stale token look like a session, so
 * it is removed on boot, and a notice explains why the user has to sign in
 * again. Returns whether a legacy session was actually there.
 */
export function clearLegacySession(
  storage: Pick<Storage, "getItem" | "removeItem"> | undefined,
  notice: Pick<Storage, "setItem"> | undefined,
): boolean {
  if (storage === undefined) return false;

  try {
    if (storage.getItem("auth") === null) return false;

    storage.removeItem("auth");
  } catch {
    // Storage can be blocked; nothing to clean up then.
    return false;
  }

  try {
    notice?.setItem(reloginNoticeKey, "1");
  } catch {
    // The notice is a courtesy; a blocked session storage only loses it.
  }

  return true;
}

/** Whether the legacy-session notice should be shown on the sign-in screen. */
export function readReloginNotice(
  storage: Pick<Storage, "getItem"> | undefined,
): boolean {
  if (storage === undefined) return false;

  try {
    return storage.getItem(reloginNoticeKey) !== null;
  } catch {
    return false;
  }
}

/** Dismisses the notice once the person has signed in again. */
export function clearReloginNotice(
  storage: Pick<Storage, "removeItem"> | undefined,
): void {
  try {
    storage?.removeItem(reloginNoticeKey);
  } catch {
    // Nothing to clear.
  }
}
