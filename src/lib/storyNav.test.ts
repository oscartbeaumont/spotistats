import { describe, expect, it } from "vitest";

import {
  clampIndex,
  initialStoryNav,
  storyNavReducer,
} from "./storyNav";

const nav = (count: number) => initialStoryNav(count);

describe("clampIndex", () => {
  it("clamps into range", () => {
    expect(clampIndex(-1, 5)).toBe(0);
    expect(clampIndex(2, 5)).toBe(2);
    expect(clampIndex(9, 5)).toBe(4);
    expect(clampIndex(0, 0)).toBe(0);
  });
});

describe("storyNavReducer.next", () => {
  it("advances forward and records the direction", () => {
    const next = storyNavReducer(nav(4), { type: "next" });

    expect(next.index).toBe(1);
    expect(next.revision).toBe(1);
    expect(next.direction).toBe(1);
  });

  it("does nothing on the last card", () => {
    const state = storyNavReducer(
      storyNavReducer(storyNavReducer(nav(3), { type: "next" }), { type: "next" }),
      { type: "next" },
    );

    expect(state.index).toBe(2);
    expect(state.revision).toBe(2);
  });
});

describe("storyNavReducer.prev", () => {
  it("moves backward and records the direction", () => {
    const state = storyNavReducer(
      storyNavReducer(nav(4), { type: "next" }),
      { type: "prev" },
    );

    expect(state.index).toBe(0);
    expect(state.revision).toBe(2);
    expect(state.direction).toBe(-1);
  });

  it("restarts the first card without leaving it", () => {
    const state = storyNavReducer(nav(4), { type: "prev" });

    expect(state.index).toBe(0);
    expect(state.revision).toBe(1);
  });
});

describe("storyNavReducer.pause", () => {
  it("toggles, pauses and resumes", () => {
    expect(storyNavReducer(nav(3), { type: "togglePause" }).paused).toBe(true);
    expect(storyNavReducer(nav(3), { type: "pause" }).paused).toBe(true);
    expect(storyNavReducer(nav(3), { type: "resume" }).paused).toBe(false);
  });

  it("pause and resume are idempotent", () => {
    const paused = storyNavReducer(nav(3), { type: "pause" });

    expect(storyNavReducer(paused, { type: "pause" })).toBe(paused);

    const resumed = storyNavReducer(paused, { type: "resume" });

    expect(storyNavReducer(resumed, { type: "resume" })).toBe(resumed);
  });
});

describe("storyNavReducer.replay", () => {
  it("returns to the intro and restarts", () => {
    const moved = storyNavReducer(storyNavReducer(nav(4), { type: "next" }), { type: "next" });
    const replay = storyNavReducer(moved, { type: "replay" });

    expect(replay.index).toBe(0);
    expect(replay.revision).toBe(moved.revision + 1);
    expect(replay.direction).toBe(1);
  });
});

describe("storyNavReducer.setCount", () => {
  it("resets to the first card with the new count", () => {
    const state = storyNavReducer(nav(3), { type: "setCount", count: 6 });

    expect(state.count).toBe(6);
    expect(state.index).toBe(0);
    expect(state.revision).toBe(1);
  });
});
