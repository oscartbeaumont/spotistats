import type { ConfigError } from "effect/Config";

import type { UpstreamError } from "~/api";

import type { CryptoKeyInvalid } from "../crypto";
import type { OAuthIntent } from "../db/oauthStates";
import type { ServiceError } from "../services/errors";
import type { ServiceIdentity } from "../services/MusicService";

/**
 * The pure decisions behind the OAuth routes (ARCHITECTURE §5, T11).
 *
 * Keeping them here means every row of the outcome table is a unit test, and
 * the HTTP routes only carry out what `decideAuthOutcome` already decided.
 * Nothing in this module reads the environment, the database or a request.
 */

/** The intents `start` accepts. The database stores the same three. */
export const authIntents = [
  "signin",
  "link",
  "scopes",
] as const satisfies readonly OAuthIntent[];

export const isAuthIntent = (value: string | null): value is OAuthIntent =>
  value !== null && (authIntents as readonly string[]).includes(value);

/** How much a scope upgrade asks for. Sign-in and linking always use read. */
export const accessLevels = ["read", "write"] as const;

export type AccessLevel = (typeof accessLevels)[number];

export const isAccessLevel = (value: string | null): value is AccessLevel =>
  value !== null && (accessLevels as readonly string[]).includes(value);

/**
 * Reads the facts the decision needs.
 *
 * For link and scopes, `sessionAccountId` is the account recorded on the state
 * row when the flow started, not whichever session exists at callback time: the
 * state names the account the user was signed in as, and a lost cookie must not
 * make a link impossible.
 */
export interface AuthFacts {
  readonly intent: OAuthIntent;
  readonly sessionAccountId: string | null;
  /** The account that already owns this provider identity, if any. */
  readonly existingAccountId: string | null;
}

/**
 * What the callback should do, one row of the ARCHITECTURE §5 table.
 *
 * Only `link` can produce a merge offer: a `signin` with an identity always
 * signs into the account that identity belongs to, because otherwise a user
 * who clicked the wrong button could be offered a merge they never asked for.
 */
export type AuthOutcome =
  | { readonly kind: "signin-existing"; readonly accountId: string }
  | { readonly kind: "create-account" }
  | {
      readonly kind: "link";
      readonly accountId: string;
      readonly alreadyLinked: boolean;
    }
  | {
      readonly kind: "merge";
      /** The signed-in account A, which survives (T22). */
      readonly survivorAccountId: string;
      /** The account B the identity already belongs to. */
      readonly mergedAccountId: string;
    }
  | { readonly kind: "scopes"; readonly accountId: string }
  | { readonly kind: "signin-required" }
  | { readonly kind: "not-connected" }
  | { readonly kind: "account-mismatch" };

export const decideAuthOutcome = (facts: AuthFacts): AuthOutcome => {
  const { intent, sessionAccountId, existingAccountId } = facts;

  switch (intent) {
    case "signin":
      return existingAccountId === null
        ? { kind: "create-account" }
        : { kind: "signin-existing", accountId: existingAccountId };

    case "link": {
      if (sessionAccountId === null) return { kind: "signin-required" };

      if (existingAccountId === null) {
        return {
          kind: "link",
          accountId: sessionAccountId,
          alreadyLinked: false,
        };
      }

      if (existingAccountId === sessionAccountId) {
        return {
          kind: "link",
          accountId: sessionAccountId,
          alreadyLinked: true,
        };
      }

      return {
        kind: "merge",
        survivorAccountId: sessionAccountId,
        mergedAccountId: existingAccountId,
      };
    }

    case "scopes": {
      if (sessionAccountId === null) return { kind: "signin-required" };
      if (existingAccountId === null) return { kind: "not-connected" };

      // A scope upgrade may only touch the connection of the account that
      // asked for it; another account's identity needs a merge, which only
      // `link` may offer.
      if (existingAccountId !== sessionAccountId) {
        return { kind: "account-mismatch" };
      }

      return { kind: "scopes", accountId: sessionAccountId };
    }
  }
};

/** The fixed codes `/signin?error=` accepts. Only these ever reach the URL. */
export type AuthErrorReason =
  | "access_denied"
  | "unavailable"
  | "rejected"
  | "expired"
  | "state_mismatch"
  | "missing_code"
  | "token_expired"
  | "scope_missing"
  | "service_unavailable"
  | "signin_required"
  | "not_connected"
  | "account_mismatch"
  | "internal";

/** Where a failed handshake sends the browser. */
export const signinErrorLocation = (reason: AuthErrorReason): string =>
  `/signin?error=${reason}`;

/**
 * Maps the provider's `error` parameter to a code the sign-in page knows.
 *
 * A user who cancels the consent screen is an expected outcome and must not
 * read like a failure, so `access_denied` keeps its own code. Everything else
 * is a rejection; only outages are distinguished because they are worth
 * retrying rather than reporting.
 */
export const providerErrorReason = (error: string): AuthErrorReason => {
  switch (error) {
    case "access_denied":
      return "access_denied";
    case "server_error":
    case "temporarily_unavailable":
      return "unavailable";
    case "invalid_scope":
      // Our own scope list was wrong, so this is a bug rather than a user
      // problem; the sign-in page reports it without asking for a retry.
      return "internal";
    default:
      return "rejected";
  }
};

/**
 * Every failure the routes can raise: the provider, the database, the token
 * key, and the configuration the database layer reads when it is built.
 */
export type AuthFailure =
  | ServiceError
  | UpstreamError
  | CryptoKeyInvalid
  | ConfigError;

const isOutage = (status: number | null): boolean =>
  status === 429 || (status !== null && status >= 500);

/**
 * Turns a typed failure into a reason code (the old `callbackFailureReason`).
 *
 * Upstream outages and rate limits share `unavailable` because they are
 * retryable; a rejected authorization becomes `token_expired`; everything else
 * is `internal` because the user cannot act on it.
 */
export const failureReason = (failure: AuthFailure): AuthErrorReason => {
  switch (failure._tag) {
    case "ServiceUnauthorized":
      return "token_expired";
    case "ServiceScopeMissing":
      return "scope_missing";
    case "ServiceDisabled":
    case "ServiceNotSupported":
      return "service_unavailable";
    case "ServiceRateLimited":
    case "ServiceQuotaExhausted":
    case "UpstreamLimiterUnavailable":
      return "unavailable";
    case "ServiceUpstreamError":
      if (isOutage(failure.status)) return "unavailable";
      return failure.message.includes("invalid_client")
        ? "internal"
        : "rejected";
    case "UpstreamError":
      return isOutage(failure.status) ? "unavailable" : "internal";
    case "CryptoKeyInvalid":
    case "ConfigError":
      return "internal";
  }
};

/**
 * The display name a brand-new account starts with.
 *
 * Providers do not all supply one; the email's local part is recognisable and
 * the profile settings let the user change it, so neither fallback traps them.
 */
export const displayNameFor = (identity: ServiceIdentity): string => {
  const name = identity.displayName?.trim();

  if (name) return name;

  const localPart = identity.email?.split("@")[0]?.trim();

  return localPart || "Listener";
};

/**
 * Validates the `return` query parameter (ARCHITECTURE §10).
 *
 * Only a path on this origin is allowed: a leading `//` would send the browser
 * to another host, and a backslash is read as a slash by some browsers. An
 * invalid value falls back to the home page rather than failing the sign-in.
 */
export const sanitizeReturnTo = (value: string | null | undefined): string => {
  if (!value || value.length > 512) return "/";
  if (!value.startsWith("/")) return "/";

  // `//host` and `/\\host` are protocol-relative in browsers.
  if (value.startsWith("//") || value.startsWith("/\\")) return "/";

  // Control characters could split the Location header.
  // oxlint-disable-next-line eslint/no-control-regex -- rejecting them is the point
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return "/";

  return value;
};

/**
 * Keeps a timezone the browser sent usable.
 *
 * `Intl` is the only authority on IANA names and is present in Workers and in
 * Node, so a name it rejects is one the rest of the app cannot use either. A
 * missing or malformed value falls back to UTC rather than failing sign-in.
 */
export const normalizeTimezone = (value: string | null | undefined): string => {
  const candidate = value?.trim();

  if (!candidate || candidate.length > 64) return "UTC";

  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: candidate });

    return candidate;
  } catch {
    return "UTC";
  }
};
