import { describe, expect, it } from "vitest";

import { nextPacificMidnightMs } from "./pacific";

/**
 * The YouTube budget resets at midnight in California, so the tests pin the
 * instants around both DST changes: a fixed 24-hour offset would be wrong by
 * an hour for half the year.
 */

const midnight = (iso: string) => Date.parse(iso);

describe("nextPacificMidnightMs", () => {
  it("returns the next midnight in winter, when Pacific is UTC-8", () => {
    expect(nextPacificMidnightMs(midnight("2026-12-08T12:00:00Z"))).toBe(
      midnight("2026-12-09T08:00:00Z"),
    );
  });

  it("keeps March 8 midnight on PST before the clocks spring forward", () => {
    // 2026-03-08T04:00Z is 20:00 on March 7 in Los Angeles. The clocks move at
    // 02:00 on March 8, so the coming midnight is still UTC-8.
    expect(nextPacificMidnightMs(midnight("2026-03-08T04:00:00Z"))).toBe(
      midnight("2026-03-08T08:00:00Z"),
    );
  });

  it("moves to UTC-7 for the midnight after the spring change", () => {
    expect(nextPacificMidnightMs(midnight("2026-03-08T20:00:00Z"))).toBe(
      midnight("2026-03-09T07:00:00Z"),
    );
  });

  it("keeps November 1 midnight on PDT before the clocks fall back", () => {
    // 2026-11-01T06:30Z is 23:30 on October 31 in Los Angeles.
    expect(nextPacificMidnightMs(midnight("2026-11-01T06:30:00Z"))).toBe(
      midnight("2026-11-01T07:00:00Z"),
    );
  });

  it("moves to UTC-8 for the midnight after the autumn change", () => {
    expect(nextPacificMidnightMs(midnight("2026-11-01T20:00:00Z"))).toBe(
      midnight("2026-11-02T08:00:00Z"),
    );
  });

  it("rolls over month and year boundaries", () => {
    expect(nextPacificMidnightMs(midnight("2026-12-31T12:00:00Z"))).toBe(
      midnight("2027-01-01T08:00:00Z"),
    );
  });

  it("returns the next day's midnight from just after midnight", () => {
    expect(nextPacificMidnightMs(midnight("2026-12-08T08:00:00Z"))).toBe(
      midnight("2026-12-09T08:00:00Z"),
    );
  });
});