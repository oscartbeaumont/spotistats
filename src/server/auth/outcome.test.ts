import { describe, expect, it } from "vitest";

import { UpstreamError } from "~/api";

import { CryptoKeyInvalid } from "../crypto";
import {
  ServiceDisabled,
  ServiceNotSupported,
  ServiceQuotaExhausted,
  ServiceRateLimited,
  ServiceScopeMissing,
  ServiceUnauthorized,
  ServiceUpstreamError,
} from "../services/errors";
import {
  decideAuthOutcome,
  displayNameFor,
  failureReason,
  isAccessLevel,
  isAuthIntent,
  normalizeTimezone,
  providerErrorReason,
  sanitizeReturnTo,
  signinErrorLocation,
} from "./outcome";

describe("decideAuthOutcome", () => {
  it("signs a new identity into a new account", () => {
    expect(
      decideAuthOutcome({
        intent: "signin",
        sessionAccountId: null,
        existingAccountId: null,
      }),
    ).toEqual({ kind: "create-account" });
  });

  it("signs an existing identity into its own account, never a merge", () => {
    // Even while another account is signed in: a signin click belongs to the
    // identity, so the browser switches accounts instead of offering a merge.
    expect(
      decideAuthOutcome({
        intent: "signin",
        sessionAccountId: "account-a",
        existingAccountId: "account-b",
      }),
    ).toEqual({ kind: "signin-existing", accountId: "account-b" });
  });

  it("asks a signed-out link to sign in first", () => {
    expect(
      decideAuthOutcome({
        intent: "link",
        sessionAccountId: null,
        existingAccountId: null,
      }),
    ).toEqual({ kind: "signin-required" });
  });

  it("attaches a new identity to the signed-in account", () => {
    expect(
      decideAuthOutcome({
        intent: "link",
        sessionAccountId: "account-a",
        existingAccountId: null,
      }),
    ).toEqual({ kind: "link", accountId: "account-a", alreadyLinked: false });
  });

  it("reports an identity already on this account as linked", () => {
    expect(
      decideAuthOutcome({
        intent: "link",
        sessionAccountId: "account-a",
        existingAccountId: "account-a",
      }),
    ).toEqual({ kind: "link", accountId: "account-a", alreadyLinked: true });
  });

  it("offers a merge when the identity belongs to another account", () => {
    expect(
      decideAuthOutcome({
        intent: "link",
        sessionAccountId: "account-a",
        existingAccountId: "account-b",
      }),
    ).toEqual({
      kind: "merge",
      survivorAccountId: "account-a",
      mergedAccountId: "account-b",
    });
  });

  it("asks a signed-out scope upgrade to sign in first", () => {
    expect(
      decideAuthOutcome({
        intent: "scopes",
        sessionAccountId: null,
        existingAccountId: "account-a",
      }),
    ).toEqual({ kind: "signin-required" });
  });

  it("reports a scope upgrade for an unconnected service", () => {
    expect(
      decideAuthOutcome({
        intent: "scopes",
        sessionAccountId: "account-a",
        existingAccountId: null,
      }),
    ).toEqual({ kind: "not-connected" });
  });

  it("upgrades scopes on the account's own connection", () => {
    expect(
      decideAuthOutcome({
        intent: "scopes",
        sessionAccountId: "account-a",
        existingAccountId: "account-a",
      }),
    ).toEqual({ kind: "scopes", accountId: "account-a" });
  });

  it("refuses a scope upgrade on another account without offering a merge", () => {
    // Only a link may produce a merge offer; a scope upgrade names a
    // connection the signed-in account does not own.
    expect(
      decideAuthOutcome({
        intent: "scopes",
        sessionAccountId: "account-a",
        existingAccountId: "account-b",
      }),
    ).toEqual({ kind: "account-mismatch" });
  });
});

describe("sanitizeReturnTo", () => {
  it("keeps a same-origin path", () => {
    expect(sanitizeReturnTo("/settings/connections")).toBe(
      "/settings/connections",
    );
    expect(sanitizeReturnTo("/library?tab=backups")).toBe(
      "/library?tab=backups",
    );
  });

  it("falls back to the home page for anything that leaves the origin", () => {
    for (const value of [
      null,
      undefined,
      "",
      "settings",
      "https://evil.test/",
      "//evil.test",
      String.raw`/\evil.test`,
      "/path\nwith-newline",
      "/path\u0000",
      `/${"a".repeat(600)}`,
    ]) {
      expect(sanitizeReturnTo(value), String(value)).toBe("/");
    }
  });
});

describe("normalizeTimezone", () => {
  it("keeps an IANA name the runtime accepts", () => {
    expect(normalizeTimezone("Europe/London")).toBe("Europe/London");
    expect(normalizeTimezone("  Australia/Sydney  ")).toBe("Australia/Sydney");
  });

  it("falls back to UTC for missing, unknown or oversized values", () => {
    for (const value of [null, undefined, "", "Mars/Olympus", "a".repeat(65)]) {
      expect(normalizeTimezone(value), String(value)).toBe("UTC");
    }
  });
});

describe("providerErrorReason", () => {
  it("keeps a cancellation separate from a failure", () => {
    expect(providerErrorReason("access_denied")).toBe("access_denied");
  });

  it("treats provider outages as retryable", () => {
    expect(providerErrorReason("server_error")).toBe("unavailable");
    expect(providerErrorReason("temporarily_unavailable")).toBe("unavailable");
  });

  it("reports our own bad scope list as internal", () => {
    expect(providerErrorReason("invalid_scope")).toBe("internal");
  });

  it("keeps an unknown provider code reportable", () => {
    expect(providerErrorReason("something_new")).toBe("rejected");
  });
});

describe("failureReason", () => {
  it("maps a rejected authorization to a token expiry", () => {
    expect(
      failureReason(
        new ServiceUnauthorized({ service: "spotify", message: "rejected" }),
      ),
    ).toBe("token_expired");
  });

  it("maps missing scopes to the scope flow", () => {
    expect(
      failureReason(
        new ServiceScopeMissing({ service: "spotify", scopes: ["write"] }),
      ),
    ).toBe("scope_missing");
  });

  it("maps disabled and unsupported services together", () => {
    expect(failureReason(new ServiceDisabled({ service: "spotify" }))).toBe(
      "service_unavailable",
    );
    expect(
      failureReason(
        new ServiceNotSupported({ service: "spotify", capability: "history" }),
      ),
    ).toBe("service_unavailable");
  });

  it("maps every retryable limit to unavailable", () => {
    expect(
      failureReason(new ServiceRateLimited({ retryAfterMs: 1_000 })),
    ).toBe("unavailable");
    expect(
      failureReason(new ServiceQuotaExhausted({ resetsAtMs: 0 })),
    ).toBe("unavailable");
  });

  it("separates an upstream outage from a rejection", () => {
    expect(
      failureReason(
        new ServiceUpstreamError({
          service: "spotify",
          status: 503,
          message: "down",
        }),
      ),
    ).toBe("unavailable");
    expect(
      failureReason(
        new ServiceUpstreamError({
          service: "spotify",
          status: 429,
          message: "slow down",
        }),
      ),
    ).toBe("unavailable");
    expect(
      failureReason(
        new ServiceUpstreamError({
          service: "spotify",
          status: 400,
          message: "bad request",
        }),
      ),
    ).toBe("rejected");
  });

  it("treats a bad client secret as our bug, not the user's", () => {
    expect(
      failureReason(
        new ServiceUpstreamError({
          service: "spotify",
          status: 401,
          message: "invalid_client",
        }),
      ),
    ).toBe("internal");
  });

  it("maps a database failure and a bad key to internal", () => {
    expect(
      failureReason(
        new UpstreamError({
          service: "database",
          message: "locked",
          status: null,
        }),
      ),
    ).toBe("internal");
    expect(
      failureReason(new CryptoKeyInvalid({ message: "not base64" })),
    ).toBe("internal");
  });
});

describe("displayNameFor", () => {
  it("uses the provider name, then the email's local part, then a default", () => {
    const base = {
      externalUserId: "id",
      email: null,
      avatarUrl: null,
    };

    expect(displayNameFor({ ...base, displayName: "  Ada  " })).toBe("Ada");
    expect(
      displayNameFor({ ...base, displayName: null, email: "ada@example.test" }),
    ).toBe("ada");
    expect(displayNameFor({ ...base, displayName: "  ", email: null })).toBe(
      "Listener",
    );
  });
});

describe("request validation", () => {
  it("narrows intents and access levels", () => {
    expect(isAuthIntent("signin")).toBe(true);
    expect(isAuthIntent("link")).toBe(true);
    expect(isAuthIntent("scopes")).toBe(true);
    expect(isAuthIntent("merge")).toBe(false);
    expect(isAuthIntent(null)).toBe(false);

    expect(isAccessLevel("read")).toBe(true);
    expect(isAccessLevel("write")).toBe(true);
    expect(isAccessLevel("admin")).toBe(false);
  });

  it("builds a sign-in error location from a fixed code", () => {
    expect(signinErrorLocation("expired")).toBe("/signin?error=expired");
  });
});
