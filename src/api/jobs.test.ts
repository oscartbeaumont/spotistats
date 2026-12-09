import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { initialJobSnapshot } from "~/lib/jobs";

import {
  JobEvent,
  JobSocketMessage,
  MAX_ACTIVE_JOBS,
  TooManyActiveJobs,
} from "./jobs";

const decode = (value: unknown) =>
  Schema.decodeUnknownOption(JobEvent)(value);

const decodeMessage = (value: unknown) =>
  Schema.decodeUnknownOption(JobSocketMessage)(value);

const item = {
  itemKey: "spotify:4uLU6hMCjMI75M1A2tKUQC",
  status: "review",
  source: { title: "Never Gonna Give You Up" },
  chosen: null,
  candidates: [{ title: "Never Gonna Give You Up" }],
} as const;

describe("JobEvent", () => {
  it("decodes every event ARCHITECTURE §8 declares", () => {
    const events = [
      { type: "phase", phase: "matching" },
      { type: "progress", done: 2, total: 5, label: "2 of 5" },
      { type: "progress", done: 2, total: 5 },
      { type: "item", item },
      { type: "needs_review", counts: { review: 4, missing: 1 } },
      { type: "quota_wait", resumesAtMs: 1_700_000_000_000 },
      { type: "done", result: { written: 10 } },
      { type: "failed", error: "Spotify said 502" },
      { type: "failed", error: "cancelled", reason: "cancelled" },
    ];

    for (const event of events) {
      expect(Option.isSome(decode(event)), event.type).toBe(true);
    }
  });

  it("rejects an unknown event or a missing field", () => {
    expect(Option.isNone(decode({ type: "unknown" }))).toBe(true);
    expect(Option.isNone(decode({ type: "progress", done: 1 }))).toBe(true);
    expect(Option.isNone(decode({ type: "item", item: { id: 1 } }))).toBe(true);
    expect(
      Option.isNone(decode({ type: "failed", reason: "cancelled" })),
    ).toBe(true);
  });
});

describe("JobSocketMessage", () => {
  it("carries a snapshot as the first message a tab can receive", () => {
    const decoded = decodeMessage({
      type: "snapshot",
      snapshot: initialJobSnapshot(1_000),
    });

    expect(Option.isSome(decoded)).toBe(true);
  });

  it("carries the stored item, with the id the hub assigned", () => {
    const decoded = decodeMessage({
      type: "item",
      item: { ...item, id: 42 },
    });

    expect(Option.getOrNull(decoded)).toEqual({
      type: "item",
      item: { ...item, id: 42 },
    });
  });

  it("rejects an item event without a stored id", () => {
    expect(Option.isNone(decodeMessage({ type: "item", item }))).toBe(true);
  });
});

describe("TooManyActiveJobs", () => {
  it("is a declared, tagged 409 error with the limit", () => {
    const error = new TooManyActiveJobs({
      message: "Too many jobs",
      limit: MAX_ACTIVE_JOBS,
    });

    expect(error._tag).toBe("TooManyActiveJobs");
    expect(error.limit).toBe(2);
  });
});
