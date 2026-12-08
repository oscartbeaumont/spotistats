import { describe, expect, it } from "vitest";

import {
  ServiceNotSupported,
  ServiceQuotaExhausted,
  ServiceRateLimited,
  ServiceScopeMissing,
  ServiceUnauthorized,
  ServiceUpstreamError,
  UpstreamLimiterUnavailable,
} from "../services/errors";
import { UpstreamError } from "~/api/errors";
import {
  autoPauseAfterMs,
  classifySyncFailure,
  isPermanentStatus,
  isSyncableService,
  manualRefreshIntervalMs,
  reauthWarningLeadMs,
  refreshlessServices,
  syncIntervalMs,
} from "./policy";

const T0 = 1_760_000_000_000;

const failure = (error: Parameters<typeof classifySyncFailure>[0]["error"]) =>
  classifySyncFailure({
    service: "spotify",
    error,
    now: T0,
    intervalMs: syncIntervalMs("spotify"),
  });

describe("sync policy", () => {
  it("polls the services with incremental history every fifteen minutes", () => {
    expect(syncIntervalMs("spotify")).toBe(15 * 60_000);
    expect(syncIntervalMs("apple-music")).toBe(15 * 60_000);
    expect(syncIntervalMs("lastfm")).toBe(15 * 60_000);
    // A service without an entry still gets the default rather than NaN.
    expect(syncIntervalMs("unknown-service")).toBe(15 * 60_000);
  });

  it("only syncs services that report history", () => {
    expect(isSyncableService("spotify")).toBe(true);
    expect(isSyncableService("apple-music")).toBe(true);
    expect(isSyncableService("lastfm")).toBe(true);
    expect(isSyncableService("youtube-music")).toBe(false);
    expect(isSyncableService("soundcloud")).toBe(false);
    expect(isSyncableService("not-a-service")).toBe(false);
  });

  it("pauses after six months and warns a week before a credential expires", () => {
    expect(autoPauseAfterMs).toBe(183 * 24 * 60 * 60 * 1000);
    expect(reauthWarningLeadMs).toBe(7 * 24 * 60 * 60 * 1000);
    expect(manualRefreshIntervalMs).toBe(60_000);
    expect(refreshlessServices).toEqual(["apple-music"]);
  });

  it("treats 401 and 403 as permanent but never 400", () => {
    expect(isPermanentStatus(401)).toBe(true);
    expect(isPermanentStatus(403)).toBe(true);
    expect(isPermanentStatus(400)).toBe(false);
    expect(isPermanentStatus(404)).toBe(false);
    expect(isPermanentStatus(503)).toBe(false);
    expect(isPermanentStatus(null)).toBe(false);
  });

  it("records a rejected request as a retry, not a dead authorization", () => {
    const action = failure(
      new ServiceUpstreamError({
        service: "spotify",
        status: 400,
        message: "Invalid timestamp",
      }),
    );

    expect(action).toEqual({
      kind: "retry",
      lastError: "spotify: Invalid timestamp",
      nextSyncAfter: T0 + 15 * 60_000,
    });
  });

  it("asks for a reconnect on a rejected token or a missing scope", () => {
    expect(
      failure(
        new ServiceUnauthorized({ service: "spotify", message: "rejected" }),
      ),
    ).toEqual({ kind: "reauth", lastError: "spotify: rejected" });

    expect(
      failure(
        new ServiceScopeMissing({
          service: "spotify",
          scopes: ["user-read-recently-played"],
        }),
      ),
    ).toEqual({
      kind: "reauth",
      lastError: "spotify: reconnect to grant user-read-recently-played",
    });
  });

  it("keeps the limiter's retry hint for a rate limit", () => {
    expect(
      failure(
        new ServiceRateLimited({ retryAfterMs: 90_000 }),
      ),
    ).toEqual({
      kind: "retry",
      lastError: "spotify: rate limited; retrying in 90s",
      nextSyncAfter: T0 + 90_000,
    });
  });

  it("waits for a quota reset", () => {
    expect(
      failure(
        new ServiceQuotaExhausted({ resetsAtMs: T0 + 3 * 60 * 60_000 }),
      ),
    ).toEqual({
      kind: "retry",
      lastError: `spotify: daily quota exhausted until ${new Date(T0 + 3 * 60 * 60_000).toISOString()}`,
      nextSyncAfter: T0 + 3 * 60 * 60_000,
    });
  });

  it("never spins on an implementation this build lacks", () => {
    const action = failure(
      new ServiceNotSupported({ service: "lastfm", capability: "history" }),
    );

    expect(action.kind).toBe("retry");
    if (action.kind === "retry") {
      expect(action.nextSyncAfter).toBe(T0 + 24 * 60 * 60_000);
    }
  });

  it("backs off briefly when the limiter object is unreachable", () => {
    const action = failure(
      new UpstreamLimiterUnavailable({ service: "spotify", message: "rpc" }),
    );

    expect(action).toEqual({
      kind: "retry",
      lastError: "spotify: rpc",
      nextSyncAfter: T0 + 5 * 60_000,
    });
  });

  it("never asks for a reconnect when the app's own secret is rejected", () => {
    // A rotated client secret fails every account at once; demanding a new
    // sign-in from each would be both useless and alarming.
    const action = failure(
      new ServiceUpstreamError({
        service: "spotify",
        status: 401,
        message: 'spotify failed (401): {"error":"invalid_client"}',
      }),
    );

    expect(action).toEqual({
      kind: "retry",
      lastError: 'spotify: spotify failed (401): {"error":"invalid_client"}',
      nextSyncAfter: T0 + 15 * 60_000,
    });
  });

  it("still asks for a reconnect on a real 401", () => {
    expect(
      failure(
        new ServiceUpstreamError({
          service: "spotify",
          status: 401,
          message: "spotify rejected the access token",
        }),
      ),
    ).toEqual({
      kind: "reauth",
      lastError: "spotify: spotify rejected the access token",
    });
  });

  it("retries a database failure at the next interval", () => {
    const action = failure(
      new UpstreamError({
        service: "database",
        message: "D1 unavailable",
        status: null,
      }),
    );

    expect(action).toEqual({
      kind: "retry",
      lastError: "D1 unavailable",
      nextSyncAfter: T0 + 15 * 60_000,
    });
  });
});
