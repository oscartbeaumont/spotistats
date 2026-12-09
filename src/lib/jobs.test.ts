import { describe, expect, it } from "vitest";

import type { JobEvent, JobSnapshot } from "~/api/jobs";

import {
  acceptsEvent,
  applyJobEvent,
  initialJobSnapshot,
  isTerminal,
  PROGRESS_WRITE_INTERVAL_MS,
  progressWritePlan,
} from "./jobs";

const at = 1_000;

const apply = (snapshot: JobSnapshot, event: JobEvent, now = at) =>
  applyJobEvent(snapshot, event, now);

const cancelled = (): JobSnapshot =>
  applyJobEvent(
    initialJobSnapshot(at),
    { type: "failed", error: "cancelled", reason: "cancelled" },
    at,
  );

const succeeded = (): JobSnapshot =>
  applyJobEvent(
    initialJobSnapshot(at),
    { type: "done", result: { written: 1 } },
    at,
  );

const matching = (): JobSnapshot =>
  applyJobEvent(
    initialJobSnapshot(at),
    { type: "phase", phase: "matching" },
    at,
  );

describe("initialJobSnapshot", () => {
  it("starts queued with no progress", () => {
    expect(initialJobSnapshot(at)).toEqual({
      status: "queued",
      phase: null,
      progress: null,
      needsReview: null,
      quotaWait: null,
      done: null,
      failed: null,
      updatedAt: at,
    });
  });
});

describe("applyJobEvent", () => {
  it("moves a queued job to running on its first phase", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "phase",
      phase: "matching",
    });

    expect(snapshot.status).toBe("running");
    expect(snapshot.phase).toBe("matching");
    expect(snapshot.updatedAt).toBe(at);
  });

  it("separates the writing phase so the UI can label it", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "phase",
      phase: "writing",
    });

    expect(snapshot.status).toBe("writing");
  });

  it("records progress, with and without a label", () => {
    const labelled = apply(initialJobSnapshot(at), {
      type: "progress",
      done: 3,
      total: 10,
      label: "Matched 3 of 10",
    });
    const unlabelled = apply(labelled, {
      type: "progress",
      done: 4,
      total: 10,
    });

    expect(labelled.status).toBe("running");
    expect(labelled.progress).toEqual({
      done: 3,
      total: 10,
      label: "Matched 3 of 10",
    });
    expect(unlabelled.progress).toEqual({ done: 4, total: 10 });
  });

  it("keeps a review or a quota wait across progress events", () => {
    const review = apply(initialJobSnapshot(at), {
      type: "needs_review",
      counts: { review: 12, missing: 3 },
    });
    const afterProgress = apply(review, {
      type: "progress",
      done: 1,
      total: 2,
    });
    const quota = apply(review, {
      type: "quota_wait",
      resumesAtMs: at + 60_000,
    });

    expect(review.status).toBe("needs_review");
    expect(review.needsReview).toEqual({ review: 12, missing: 3 });
    expect(afterProgress.status).toBe("needs_review");
    expect(quota.status).toBe("waiting_quota");
    expect(quota.quotaWait).toEqual({ resumesAtMs: at + 60_000 });
  });

  it("ignores an item's details in the snapshot but still marks it running", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "item",
      item: {
        itemKey: "track-1",
        status: "matched",
        source: { title: "One" },
        chosen: { title: "One" },
        candidates: [],
      },
    });

    expect(snapshot.status).toBe("running");
    expect(snapshot.progress).toBeNull();
  });

  it("finishes succeeded with the workflow's result", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "done",
      result: { written: 12 },
    });

    expect(snapshot.status).toBe("succeeded");
    expect(snapshot.done).toEqual({ result: { written: 12 } });
    expect(isTerminal(snapshot.status)).toBe(true);
  });

  it("finishes failed with the message", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "failed",
      error: "Spotify said 502",
    });

    expect(snapshot.status).toBe("failed");
    expect(snapshot.failed).toEqual({
      error: "Spotify said 502",
      reason: null,
    });
  });

  it("finishes cancelled when that is the reason", () => {
    const snapshot = apply(initialJobSnapshot(at), {
      type: "failed",
      error: "cancelled",
      reason: "cancelled",
    }, at);

    expect(snapshot.status).toBe("cancelled");
    expect(snapshot.failed?.reason).toBe("cancelled");
    expect(isTerminal(snapshot.status)).toBe(true);
  });
});

describe("acceptsEvent", () => {
  it("ignores a late done after a cancel", () => {
    const snapshot = cancelled();

    expect(acceptsEvent(snapshot, { type: "done", result: {} }, at)).toBe(
      false,
    );
    expect(
      acceptsEvent(snapshot, { type: "failed", error: "Spotify said 502" }, at),
    ).toBe(false);
  });

  it("ignores a late failure after a success", () => {
    expect(
      acceptsEvent(succeeded(), { type: "failed", error: "Spotify said 502" }, at),
    ).toBe(false);
  });

  it("accepts a replay of the same terminal event for a D1 retry", () => {
    expect(
      acceptsEvent(
        cancelled(),
        { type: "failed", error: "cancelled", reason: "cancelled" },
        at,
      ),
    ).toBe(true);
    expect(
      acceptsEvent(succeeded(), { type: "done", result: { written: 1 } }, at),
    ).toBe(true);
  });

  it("accepts everything while the job is still active", () => {
    const running = applyJobEvent(
      initialJobSnapshot(at),
      { type: "phase", phase: "matching" },
      at,
    );

    expect(acceptsEvent(running, { type: "done", result: {} }, at)).toBe(true);
    expect(
      acceptsEvent(running, { type: "failed", error: "boom" }, at),
    ).toBe(true);
  });
});

describe("progressWritePlan", () => {
  it("forces a write when the status changes inside the throttle window", () => {
    const previous = matching();
    const reviewing = applyJobEvent(
      previous,
      { type: "needs_review", counts: { review: 12, missing: 3 } },
      at + 200,
    );
    const plan = progressWritePlan(
      previous,
      reviewing,
      at,
      at + 200,
      PROGRESS_WRITE_INTERVAL_MS,
    );

    expect(plan).toEqual({ write: true, flushAtMs: null });
  });

  it("schedules a trailing flush when progress is skipped", () => {
    const previous = matching();
    const progress = applyJobEvent(
      previous,
      { type: "progress", done: 5, total: 10 },
      at + 200,
    );
    const plan = progressWritePlan(
      previous,
      progress,
      at,
      at + 200,
      PROGRESS_WRITE_INTERVAL_MS,
    );

    expect(plan).toEqual({
      write: false,
      flushAtMs: at + PROGRESS_WRITE_INTERVAL_MS,
    });
  });

  it("writes once the interval has passed", () => {
    const previous = matching();
    const progress = applyJobEvent(
      previous,
      { type: "progress", done: 5, total: 10 },
      at + 1_000,
    );

    expect(
      progressWritePlan(previous, progress, at, at + 1_000),
    ).toEqual({ write: true, flushAtMs: null });
  });

  it("writes a terminal status even inside the window", () => {
    const previous = matching();
    const done = applyJobEvent(
      previous,
      { type: "done", result: { written: 1 } },
      at + 100,
    );

    expect(progressWritePlan(previous, done, at, at + 100)).toEqual({
      write: true,
      flushAtMs: null,
    });
  });
});

describe("isTerminal", () => {
  it("is true only for the three finished statuses", () => {
    expect(isTerminal("queued")).toBe(false);
    expect(isTerminal("running")).toBe(false);
    expect(isTerminal("needs_review")).toBe(false);
    expect(isTerminal("writing")).toBe(false);
    expect(isTerminal("waiting_quota")).toBe(false);
    expect(isTerminal("succeeded")).toBe(true);
    expect(isTerminal("failed")).toBe(true);
    expect(isTerminal("cancelled")).toBe(true);
  });
});
