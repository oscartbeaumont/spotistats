import { describe, expect, it } from "vitest";

import type { HistoryPrecision, ServiceId, SessionIdentity } from "~/api";

import { historyEnableTarget } from "./history";

const identity = (patch: Partial<SessionIdentity> = {}): SessionIdentity => ({
  id: "identity-1",
  service: "spotify",
  externalUserId: "external-1",
  displayName: null,
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "",
  status: "active",
  historySync: "off",
  historyConsentedAt: null,
  lastSyncAt: null,
  lastError: null,
  createdAt: 0,
  ...patch,
});

const precision =
  (overrides: Partial<Record<ServiceId, HistoryPrecision>> = {}) =>
  (service: ServiceId): HistoryPrecision =>
    overrides[service] ?? "exact";

describe("historyEnableTarget", () => {
  it("has nothing to enable without a connection", () => {
    expect(historyEnableTarget([], precision())).toBeNull();
  });

  it("skips a connection that is already recording", () => {
    expect(
      historyEnableTarget([identity({ historySync: "on" })], precision()),
    ).toBeNull();
  });

  it("skips a service with no listening history", () => {
    expect(
      historyEnableTarget(
        [identity()],
        precision({ spotify: "none" }),
      ),
    ).toBeNull();
  });

  it("skips a connection that needs to be reconnected", () => {
    expect(
      historyEnableTarget(
        [identity({ status: "reauth_required" })],
        precision(),
      ),
    ).toBeNull();
  });

  it("resumes a paused connection", () => {
    const paused = identity({ historySync: "paused" });

    expect(historyEnableTarget([paused], precision())).toBe(paused);
  });

  it("picks the first eligible connection in order", () => {
    const first = identity({ id: "first", service: "lastfm" });
    const second = identity({ id: "second" });

    expect(
      historyEnableTarget(
        [identity({ status: "revoked" }), first, second],
        precision(),
      ),
    ).toBe(first);
  });
});
