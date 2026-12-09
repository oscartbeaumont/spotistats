import { afterEach, describe, expect, it, vi } from "vitest";

import { ulid } from "./ulid";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Reads the 48-bit millisecond timestamp back out of an id. */
const timeOf = (id: string) => {
  let time = 0;

  for (const character of id.slice(0, 10)) {
    time = time * 32 + alphabet.indexOf(character);
  }

  return time;
};

const at = (time: number) => {
  vi.useFakeTimers();
  vi.setSystemTime(time);
};

afterEach(() => {
  vi.useRealTimers();
});

describe("ulid", () => {
  // First: later tests move the clock forward from here, and the generator
  // deliberately never goes back.
  it("encodes the millisecond timestamp", () => {
    // The example from the ULID spec: 01ARZ3NDEKTSV4RRFFQ69G5FAV.
    at(1_469_922_850_259);

    expect(ulid().slice(0, 10)).toBe("01ARZ3NDEK");
  });

  it("has the ULID shape", () => {
    at(4_000_000_000_000);

    const id = ulid();

    expect(id).toHaveLength(26);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("round-trips the current time", () => {
    at(4_123_456_789_012);

    expect(timeOf(ulid())).toBe(4_123_456_789_012);
  });

  it("increases strictly for ids minted in the same millisecond", () => {
    at(4_200_000_000_000);

    const ids = Array.from({ length: 1_000 }, () => ulid());

    expect(new Set(ids).size).toBe(ids.length);

    for (const [index, id] of ids.entries()) {
      if (index === 0) continue;

      expect(id > (ids[index - 1] ?? "")).toBe(true);
    }
  });

  it("increases across milliseconds", () => {
    at(4_300_000_000_000);
    const first = ulid();

    at(4_300_000_000_001);
    const second = ulid();

    expect(second > first).toBe(true);
    expect(timeOf(second)).toBe(4_300_000_000_001);
  });

  it("keeps increasing when the clock steps back", () => {
    at(4_400_000_000_000);
    const first = ulid();

    at(4_399_999_999_000);
    const second = ulid();

    expect(second > first).toBe(true);
  });

  it("sorts chronologically without decoding", () => {
    const ids: string[] = [];

    for (let second = 0; second < 5; second += 1) {
      at(4_500_000_000_000 + second * 1_000);
      ids.push(ulid(), ulid(), ulid());
    }

    expect([...ids].sort()).toEqual(ids);
  });
});
