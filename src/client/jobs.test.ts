import { describe, expect, it } from "vitest";

import type { JobItem, JobSnapshot } from "~/api/jobs";
import { initialJobSnapshot } from "~/lib/jobs";

import {
  applySocketMessage,
  decodeSocketMessage,
  initialLiveJobState,
  mergePolledStatus,
  reconnectDelayMs,
} from "./jobs";

const item = (id: number): JobItem => ({
  id,
  itemKey: `key-${id}`,
  status: "matched",
  source: { title: `Track ${id}` },
  chosen: { title: `Track ${id}` },
  candidates: [],
});

const started = (): JobSnapshot => initialJobSnapshot(1_000);

describe("decodeSocketMessage", () => {
  it("decodes a snapshot and an event", () => {
    expect(
      decodeSocketMessage(
        JSON.stringify({ type: "snapshot", snapshot: started() }),
      )?.type,
    ).toBe("snapshot");
    expect(
      decodeSocketMessage(JSON.stringify({ type: "phase", phase: "matching" }))
        ?.type,
    ).toBe("phase");
  });

  it("rejects junk instead of throwing", () => {
    expect(decodeSocketMessage("not json")).toBeNull();
    expect(decodeSocketMessage(JSON.stringify({ type: "nope" }))).toBeNull();
    expect(decodeSocketMessage(new Uint8Array([1, 2]))).toBeNull();
  });
});

describe("applySocketMessage", () => {
  it("replaces the state from the reconnect snapshot", () => {
    const snapshot = applySocketMessage(initialLiveJobState(), {
      type: "snapshot",
      snapshot: {
        ...started(),
        status: "running",
        progress: { done: 2, total: 10 },
      },
    });

    expect(snapshot.snapshot?.status).toBe("running");
    expect(snapshot.snapshot?.progress).toEqual({ done: 2, total: 10 });
    expect(snapshot.error).toBeNull();
  });

  it("folds events into the snapshot and appends items", () => {
    const first = applySocketMessage(
      { ...initialLiveJobState(), snapshot: started() },
      { type: "item", item: item(1) },
      2_000,
    );
    const second = applySocketMessage(
      first,
      { type: "item", item: item(2) },
      3_000,
    );
    const progress = applySocketMessage(second, {
      type: "progress",
      done: 2,
      total: 6,
    });

    expect(second.items.map((entry) => entry.itemKey)).toEqual([
      "key-1",
      "key-2",
    ]);
    expect(second.snapshot?.status).toBe("running");
    expect(progress.snapshot?.progress).toEqual({ done: 2, total: 6 });
    expect(progress.items).toHaveLength(2);
  });

  it("starts from a queued snapshot when an event arrives first", () => {
    const state = applySocketMessage(initialLiveJobState(), {
      type: "phase",
      phase: "writing",
    });

    expect(state.snapshot?.status).toBe("writing");
    expect(state.snapshot?.phase).toBe("writing");
  });

  it("records the terminal state", () => {
    const failed = applySocketMessage(
      { ...initialLiveJobState(), snapshot: started() },
      { type: "failed", error: "Spotify said 502" },
    );
    const cancelled = applySocketMessage(
      { ...initialLiveJobState(), snapshot: started() },
      { type: "failed", error: "cancelled", reason: "cancelled" },
    );

    expect(failed.snapshot?.status).toBe("failed");
    expect(cancelled.snapshot?.status).toBe("cancelled");
  });
});

describe("mergePolledStatus", () => {
  it("adopts the D1 row's status over a stale snapshot", () => {
    const stale = { ...started(), status: "running" as const };

    expect(mergePolledStatus(stale, "cancelled").status).toBe("cancelled");
  });

  it("returns the same snapshot when the status agrees", () => {
    const snapshot = started();

    expect(mergePolledStatus(snapshot, "queued")).toBe(snapshot);
  });
});

describe("reconnectDelayMs", () => {
  it("backs off to a ceiling", () => {
    expect(reconnectDelayMs(1)).toBe(1_000);
    expect(reconnectDelayMs(2)).toBe(2_000);
    expect(reconnectDelayMs(3)).toBe(4_000);
    expect(reconnectDelayMs(10)).toBe(30_000);
    expect(reconnectDelayMs(0)).toBe(1_000);
  });
});
