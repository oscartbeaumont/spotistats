import { Predicate } from "effect";

import type { MergeAccountSummary, MergePreview, ServiceId } from "~/api";

import { serviceLabels } from "~/ui/services";

/**
 * The merge screen's content rules (T28).
 *
 * The screen never edits the offer: it renders what the preview endpoint
 * returned and posts the same offer back. These helpers turn the numbers and
 * service ids into the sentences DESIGN.md shows, so the copy is testable and
 * the survivor and merged cards cannot drift apart.
 */

/** "12,408" — the grouping the design uses, with a stable locale. */
export function mergeCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(Math.max(0, Math.trunc(value)));
}

/**
 * "Today" for an account created today, otherwise "Mar 2024".
 *
 * The design shows "Today" because the second account was just created by the
 * sign-in; a month is enough precision for an older one.
 */
export function mergeMemberSince(createdAt: number, now = Date.now()): string {
  const created = new Date(createdAt);
  const today = new Date(now);

  if (
    created.getFullYear() === today.getFullYear() &&
    created.getMonth() === today.getMonth() &&
    created.getDate() === today.getDate()
  ) {
    return "Today";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
  }).format(created);
}

/**
 * Avatar initials that understand a handle like "dana.l".
 *
 * The shared `initialsFor` splits on spaces only, so a one-word name gives a
 * single letter; merge cards are the one place the design shows two even for a
 * handle, and the dot or hyphen is where the second one starts.
 */
export function mergeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s._-]+/)
    .filter((part) => part !== "");

  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

/** "Spotify and Last.fm" / "Spotify, Last.fm and Apple Music". */
export function serviceList(services: readonly ServiceId[]): string {
  const names = services.map((service) => serviceLabels[service]);

  if (names.length === 0) return "";
  if (names.length === 1) return names[0] ?? "";

  return names.slice(0, -1).join(", ") + " and " + (names.at(-1) ?? "");
}

/** The line under a card that says what happens to that account. */
export function mergeAccountFootnote(
  side: "survivor" | "merged",
  services: readonly ServiceId[],
): string {
  if (side === "survivor") {
    return "This is the account you signed up with. Everything merges into it.";
  }

  if (services.length === 0) {
    return "Its plays move across. This account is closed afterwards.";
  }

  return (
    "Its plays and " +
    serviceList(services) +
    (services.length === 1 ? " connection move" : " connections move") +
    " across. This account is closed afterwards."
  );
}

/** What merging does, in the order the design lists it. */
export interface MergeExplanation {
  readonly title: string;
  readonly body: string;
}

export function mergeExplanations(
  preview: MergePreview,
): readonly MergeExplanation[] {
  const survivor = preview.survivor;
  const merged = preview.merged;
  const mergedServices = serviceList(merged.services);
  const survivorServices = serviceList(survivor.services);

  return [
    {
      title: "Combines both histories",
      body:
        mergeCount(survivor.plays) +
        " + " +
        mergeCount(merged.plays) +
        " plays, duplicates removed by track and time.",
    },
    {
      title: "Keeps every connection",
      body:
        mergedServices === ""
          ? "Every service the other account connected joins the account you keep."
          : mergedServices +
            (survivorServices === ""
              ? " joins the account you keep."
              : " join" +
                (merged.services.length === 1 ? "s" : "") +
                " " +
                survivorServices +
                " on the account you keep."),
    },
    {
      title: "Closes the other account",
      body:
        mergedServices === ""
          ? "The other account is closed afterwards. Nothing is deleted."
          : "Signing in with " +
            mergedServices +
            " afterwards lands on this account. Nothing is deleted.",
    },
  ];
}

/** The three headline numbers on an account card. */
export function mergeAccountStats(account: MergeAccountSummary) {
  return [
    { label: "plays", value: mergeCount(account.plays) },
    { label: "tracks", value: mergeCount(account.tracks) },
    { label: "member since", value: mergeMemberSince(account.createdAt) },
  ] as const;
}

/** The failure kinds the merge screen distinguishes. */
export type MergeFailureReason =
  | "invalid"
  | "expired"
  | "same-account"
  | "forbidden"
  | "not-found"
  | "unknown";

/**
 * Maps a failed preview call to the copy the page shows.
 *
 * A `MergeOfferRejected` carries its own `reason`; the other two are HTTP
 * errors the client decodes into tagged values, which keeps the status out of
 * the page's control flow.
 */
export function mergeFailureReason(error: unknown): MergeFailureReason {
  if (Predicate.isTagged(error, "MergeOfferRejected")) {
    if (Predicate.hasProperty(error, "reason")) {
      const reason = error.reason;

      if (reason === "invalid") return "invalid";
      if (reason === "expired") return "expired";
      if (reason === "same-account") return "same-account";
    }

    return "invalid";
  }

  if (Predicate.isTagged(error, "Forbidden")) return "forbidden";
  if (Predicate.isTagged(error, "NotFound")) return "not-found";

  return "unknown";
}

/** Why the offer could not be previewed, in the page's words. */
export function mergeOfferFailure(
  reason: MergeFailureReason,
) {
  switch (reason) {
    case "invalid":
      return {
        title: "This merge link is not valid.",
        description:
          "It may be incomplete. Connect the service again to get a new link.",
      };
    case "expired":
      return {
        title: "This merge link has expired.",
        description:
          "Merge links last ten minutes. Connect the service again to get a new link.",
      };
    case "same-account":
      return {
        title: "That is the same account.",
        description: "You're already signed in to it, so there's nothing to merge.",
      };
    case "forbidden":
      return {
        title: "This merge link belongs to a different account.",
        description:
          "Sign in to the account that started the connection, then open the link again.",
      };
    case "not-found":
      return {
        title: "The other account no longer exists.",
        description: "Nothing was merged. You can remove the leftover connection and retry.",
      };
    case "unknown":
      return {
        title: "The merge could not be loaded.",
        description: "Nothing has changed. Try again in a moment.",
      };
  }
}
