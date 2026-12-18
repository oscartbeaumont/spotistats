import { ServiceId } from "~/api";
import { serviceLabels } from "~/ui/services";

/**
 * The sign-in screen's content decisions, kept out of the JSX so they can be
 * tested (T28).
 *
 * The OAuth callback answers with a short `?error=` code and nothing else: no
 * provider, no message, no account. The screen turns that code into the two
 * lines of copy the design shows, names the provider it can remember, and
 * orders the buttons so the service someone used last is first.
 */

/** The provider order ARCHITECTURE §6 lists, used when there is no history. */
export const serviceOrder: readonly ServiceId[] = ServiceId.literals;

/** Where the browser remembers the last service used to sign in. */
export const lastServiceKey = "ss-last-service";

/** A notice's visual tone: a red failure or the butter relogin warning. */
export type NoticeTone = "danger" | "warn";

export interface SignInNotice {
  readonly tone: NoticeTone;
  /** The bold first line, which names the provider where it helps. */
  readonly title: string;
  readonly description: string;
}

/**
 * The sign-in error copy for an OAuth `?error=` code (ARCHITECTURE §5).
 *
 * `relogin` is not a failure: it means a stored connection expired, so it is
 * the butter notice under the buttons rather than the red one above them. An
 * absent code returns `null`; an unrecognised one gets the generic failure
 * copy rather than echoing a URL value the page does not understand.
 */
export function signInNotice(
  code: string | null | undefined,
  service: ServiceId | null = null,
): SignInNotice | null {
  if (code === null || code === undefined || code === "") return null;

  // The copy names the provider when the browser remembers one, which is how
  // the design reads ("Spotify did not finish signing you in."). A first-time
  // visitor gets the neutral wording instead of a guessed name.
  const name = service === null ? null : serviceLabels[service];
  const provider = name ?? "The service";

  switch (code) {
    case "relogin":
      return {
        tone: "warn",
        title:
          name === null
            ? "Your connection expired"
            : `Your ${name} connection expired`,
        description:
          "Sign in again to keep syncing. Your history is safe until you do.",
      };
    case "access_denied":
      return {
        tone: "danger",
        // The wording the old app used, so nobody mistakes a cancelled
        // consent screen for a bug.
        title: "You cancelled the sign-in.",
        description: "Nothing changed. Pick a service whenever you are ready.",
      };
    case "expired":
      return {
        tone: "danger",
        title: `${provider} did not finish signing you in.`,
        description:
          "The sign-in request expired or was already used. Nothing changed — try again.",
      };
    case "missing_code":
      return {
        tone: "danger",
        title: `${provider} did not finish signing you in.`,
        description:
          "The response came back incomplete. Nothing changed — try again.",
      };
    case "state_mismatch":
      return {
        tone: "danger",
        title: "Your sign-in session expired.",
        description:
          "We could not confirm it was you, so nothing changed. Try again.",
      };
    case "token_expired":
      return {
        tone: "danger",
        title:
          name === null
            ? "That connection expired."
            : `Your ${name} connection expired.`,
        description: "Sign in again to keep syncing. Your history is safe.",
      };
    case "scope_missing":
      return {
        tone: "danger",
        title: "Not every permission was granted.",
        description:
          "Sign in again and allow access, or connect a different service.",
      };
    case "unavailable":
    case "service_unavailable":
      return {
        tone: "danger",
        title: `${provider} is unavailable right now.`,
        description: "Try again in a moment, or choose another service.",
      };
    case "rejected":
      return {
        tone: "danger",
        title: `${provider} refused the sign-in.`,
        description: "Nothing changed. Try again.",
      };
    case "signin_required":
      return {
        tone: "danger",
        title: "Sign in first.",
        description: "Then connect the other service from Settings.",
      };
    case "not_connected":
      return {
        tone: "danger",
        title: "That service is not connected.",
        description: "Connect it from Settings first, then try again.",
      };
    case "account_mismatch":
      return {
        tone: "danger",
        title: "That sign-in belongs to a different account.",
        description:
          "Sign in as that account, then connect the service again.",
      };
    default:
      return {
        tone: "danger",
        title: "Something went wrong on our side.",
        description: "Nothing changed. Try again in a moment.",
      };
  }
}

/**
 * The enabled services with the last-used one first (DESIGN.md: one button per
 * enabled service, last-used first).
 *
 * `lastUsed` falls back to the first enabled service so the default screen
 * still has a "Last used" button, as the reference does.
 */
export function orderEnabledServices(
  enabled: readonly ServiceId[],
  lastUsed: ServiceId | null,
): ServiceId[] {
  const known = new Set(enabled);
  const ordered = serviceOrder.filter((service) => known.has(service));

  // A service this build knows but the config did not list is not enabled;
  // anything the config listed that this build does not know was dropped.
  const first =
    lastUsed !== null && known.has(lastUsed) ? lastUsed : (ordered[0] ?? null);

  if (first === null) return [];

  return [first, ...ordered.filter((service) => service !== first)];
}

/** The service behind the "Last used" chip, or null when nothing is enabled. */
export function lastUsedService(
  enabled: readonly ServiceId[],
  remembered: ServiceId | null,
): ServiceId | null {
  return orderEnabledServices(enabled, remembered)[0] ?? null;
}

/** Reads the remembered service, ignoring a blocked or malformed store. */
export function readLastUsedService(
  storage: Pick<Storage, "getItem"> | undefined,
): ServiceId | null {
  if (storage === undefined) return null;

  try {
    const value = storage.getItem(lastServiceKey);

    return value !== null && isServiceId(value) ? value : null;
  } catch {
    return null;
  }
}

/** Remembers the service a sign-in started with, for the next sign-in. */
export function rememberLastUsedService(
  storage: Pick<Storage, "setItem"> | undefined,
  service: ServiceId,
): void {
  try {
    storage?.setItem(lastServiceKey, service);
  } catch {
    // A blocked store only loses the ordering hint.
  }
}

/** Where an in-flight sign-in is remembered between the click and the callback. */
export const loginAttemptKey = "ss-login-attempt";

/** How long a sign-in can take to come back, matching the OAuth state lifetime. */
export const loginAttemptLifetimeMs = 10 * 60 * 1000;

type LoginAttemptStorage = Pick<
  Storage,
  "getItem" | "removeItem" | "setItem"
>;

/** Remembers that this tab left for a sign-in, so its return can be measured. */
export function beginLoginAttempt(
  storage: LoginAttemptStorage | undefined,
  now = Date.now(),
): void {
  try {
    storage?.setItem(loginAttemptKey, String(now));
  } catch {
    // A blocked store only loses the measurement.
  }
}

/**
 * Consumes a pending attempt. It counts only when the tab actually left for a
 * sign-in and came back within the OAuth state lifetime, so a stale marker
 * cannot record a later ordinary page load as a login.
 */
export function takeLoginAttempt(
  storage: LoginAttemptStorage | undefined,
  now = Date.now(),
): boolean {
  if (storage === undefined) return false;

  try {
    const value = storage.getItem(loginAttemptKey);

    if (value === null) return false;

    storage.removeItem(loginAttemptKey);

    const startedAt = Number(value);

    return (
      Number.isFinite(startedAt) &&
      now - startedAt >= 0 &&
      now - startedAt <= loginAttemptLifetimeMs
    );
  } catch {
    return false;
  }
}

/** Forgets a pending attempt when the callback came back with an error. */
export function clearLoginAttempt(
  storage: Pick<Storage, "removeItem"> | undefined,
): void {
  try {
    storage?.removeItem(loginAttemptKey);
  } catch {
    // A blocked store only loses the measurement.
  }
}

const serviceIds = new Set<string>(ServiceId.literals);

export const isServiceId = (value: string): value is ServiceId =>
  serviceIds.has(value);
