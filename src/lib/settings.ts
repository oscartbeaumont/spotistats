import type {
  Capabilities,
  PublicSummaryPeriod,
  ServiceId,
  SessionIdentity,
} from "~/api";
import type { UsernameReason } from "./usernames";

/**
 * The wording and small decisions Settings makes (T33).
 *
 * Kept out of the components so the same sentence cannot drift between the
 * badge, the dialog and the screen reader's label, and so the copy a tester
 * reads is unit tested rather than eyeballed.
 */

const numberFormat = new Intl.NumberFormat("en");

export const formatCount = (value: number): string => numberFormat.format(value);

/** "83.9h" for a duration in milliseconds, matching the tiles. */
export function formatListeningHours(ms: number): string {
  const hours = ms / 3_600_000;

  return `${hours.toFixed(1)}h`;
}

const addedFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

const shortFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});

/** "14 Mar 2024", the date a connection was added. */
export const formatAddedDate = (ms: number): string => addedFormat.format(ms);

/** "3 Dec", for a pause that started on a day. */
export const formatShortDate = (ms: number): string => shortFormat.format(ms);

/** "just now", "12 minutes ago", "3 hours ago", "5 days ago". */
export function relativeTime(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));

  if (minutes < 1) return "just now";
  if (minutes === 1) return "1 minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;

  const hours = Math.round(minutes / 60);

  if (hours === 1) return "1 hour ago";
  if (hours < 24) return `${hours} hours ago`;

  const days = Math.round(hours / 24);

  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** The one-line help under a rejected username (ARCHITECTURE §11). */
export function usernameReasonMessage(reason: UsernameReason): string {
  switch (reason) {
    case "length":
      return "Use between 3 and 20 characters.";
    case "characters":
      return "Use only a–z, 0–9, dots and underscores.";
    case "pattern":
      return "Don't start or end with a dot or underscore, or repeat them.";
    case "reserved":
      return "That name is reserved. Try another.";
    case "impersonation":
      return "That name looks official. Pick something personal instead.";
    case "profanity":
      return "That name isn't allowed.";
  }
}

export type ConnectionState =
  | "connected"
  | "needs-reconnect"
  | "paused"
  | "offline";

/**
 * What the card says, in the order that matters: a disabled service explains
 * itself before a dead credential does, because that is the one the person
 * cannot fix from here.
 */
export function connectionState(
  identity: Pick<SessionIdentity, "status" | "historySync">,
  serviceEnabled: boolean,
): ConnectionState {
  if (!serviceEnabled) return "offline";

  if (identity.status === "reauth_required" || identity.status === "revoked") {
    return "needs-reconnect";
  }

  return identity.historySync === "paused" ? "paused" : "connected";
}

export function connectionStatusLabel(state: ConnectionState): string {
  switch (state) {
    case "connected":
      return "Connected";
    case "needs-reconnect":
      return "Needs reconnect";
    case "paused":
    case "offline":
      return "Paused";
  }
}

/** The line beside the sync switch; every word comes from the identity. */
export function historySyncCopy(
  identity: Pick<
    SessionIdentity,
    "status" | "historySync" | "lastSyncAt"
  >,
  state: ConnectionState,
  service: string,
  capability: { readonly canSync: boolean; readonly canWrite: boolean },
  now: number,
): string {
  if (state === "offline") {
    return `${service} is unavailable right now, so nothing is syncing.`;
  }

  if (state === "needs-reconnect") {
    return "History sync paused — reconnect to resume.";
  }

  if (identity.historySync === "paused") {
    return identity.lastSyncAt === null
      ? "History sync paused."
      : `History sync paused since ${formatShortDate(identity.lastSyncAt)}.`;
  }

  if (!capability.canSync) {
    return capability.canWrite
      ? "History sync off — this service writes playlists only."
      : "History sync off — this service has no listening history.";
  }

  if (identity.historySync === "on") {
    return identity.lastSyncAt === null
      ? "History sync on · waiting for the first sync"
      : `History sync on · last sync ${relativeTime(identity.lastSyncAt, now)}`;
  }

  return "History sync off · new plays are not recorded";
}

/**
 * What the card calls the connection's permission.
 *
 * A service that cannot write at all is read only; one that could write but
 * has not been granted the scopes yet reads as read only too, with the
 * "Allow playlist access" link beside it.
 */
export function permissionLabel(
  capabilities: Capabilities,
  hasWriteAccess: boolean,
): string {
  return capabilities.library.playlists !== "none" && hasWriteAccess
    ? "Can create playlists"
    : "Read only";
}

/**
 * The delete dialog accepts the username or the word "delete", whether or not
 * the account has a username. Both are case-insensitive and trimmed.
 */
export function accountConfirmMatches(
  confirm: string,
  username: string | null,
): boolean {
  const typed = confirm.trim().toLowerCase();

  return (
    typed === "delete" ||
    (username !== null && typed === username.toLowerCase())
  );
}

export const periodLabels: Record<PublicSummaryPeriod, string> = {
  "30d": "30 days",
  "6m": "6 months",
  "1y": "1 year",
  all: "All time",
};

/** The periods a public page can publish, in the order it lists them. */
export const publicPeriodOrder: readonly PublicSummaryPeriod[] = [
  "30d",
  "6m",
  "1y",
  "all",
];

/**
 * Turns one period on or off and returns the list in canonical order. Turning
 * off the last period returns the list unchanged: a public page needs at
 * least one, and the API rejects an empty list.
 */
export function togglePublicPeriod(
  current: readonly PublicSummaryPeriod[],
  period: PublicSummaryPeriod,
  on: boolean,
): PublicSummaryPeriod[] {
  const next = new Set(current);

  if (on) next.add(period);
  else next.delete(period);

  if (next.size === 0) return publicPeriodOrder.filter((p) => current.includes(p));

  return publicPeriodOrder.filter((p) => next.has(p));
}

/** The path of the public page, so a link and a preview cannot disagree. */
export const publicProfilePathFor = (username: string): string =>
  `/@${username}`;

/** RFC 5321's practical ceiling for a deliverable address. */
export const maxContactEmailLength = 254;

export type ContactEmailNormalisation =
  | { readonly ok: true; readonly email: string | null }
  | { readonly ok: false };

/**
 * Trims a contact address and refuses obvious garbage. Empty or null clears
 * the choice; a client's verified flag is never part of this decision.
 */
export function normaliseContactEmail(
  raw: string | null,
): ContactEmailNormalisation {
  if (raw === null) return { ok: true, email: null };

  const email = raw.trim();

  if (email === "") return { ok: true, email: null };
  if (email.length > maxContactEmailLength) return { ok: false };
  // Whitespace and control characters would be header-injection material if
  // this address ever reaches a mail provider.
  // oxlint-disable-next-line eslint/no-control-regex -- rejecting them is the point
  if (/[\s\u0000-\u001f\u007f]/.test(email)) return { ok: false };

  const parts = email.split("@");

  if (parts.length !== 2) return { ok: false };

  const [local, domain] = parts;

  return local !== "" && domain !== ""
    ? { ok: true, email }
    : { ok: false };
}

/** One address a linked identity can offer as the contact address. */
export interface ContactEmailOption {
  readonly email: string;
  readonly verified: boolean;
  readonly service: ServiceId | null;
}

/**
 * The distinct linked-account addresses, preferring a verified row when the
 * same address appears on more than one connection.
 */
export function contactEmailOptions(
  identities: readonly Pick<
    SessionIdentity,
    "email" | "emailVerified" | "service"
  >[],
): readonly ContactEmailOption[] {
  const byAddress = new Map<string, ContactEmailOption>();

  for (const identity of identities) {
    const email = identity.email?.trim();

    if (email === undefined || email === "") continue;

    const key = email.toLowerCase();
    const existing = byAddress.get(key);

    if (existing === undefined || (!existing.verified && identity.emailVerified)) {
      byAddress.set(key, {
        email,
        verified: identity.emailVerified,
        service: identity.service,
      });
    }
  }

  return [...byAddress.values()];
}

/**
 * The address the required contact field starts with when the profile has
 * none: the first linked address, or `null` when no connection supplied one
 * and the custom input is the only path.
 */
export function defaultContactEmailOption(
  identities: readonly Pick<
    SessionIdentity,
    "email" | "emailVerified" | "service"
  >[],
): ContactEmailOption | null {
  return contactEmailOptions(identities)[0] ?? null;
}

export function contactEmailVerificationLabel(
  option: ContactEmailOption,
): string {
  return option.verified ? "Verified" : "Not verified";
}
