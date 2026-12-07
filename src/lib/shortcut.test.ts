import { describe, expect, it } from "vitest";

import { hasNativeActivation } from "./shortcut";

/**
 * The unit tests run without a DOM, so `closest` is faked: it returns the
 * element that owns the key, as a real DOM would.
 */
const eventTarget = (control: { shortcutRow?: boolean } | null) => ({
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  closest: () =>
    control
      ? {
          hasAttribute: (name: string) =>
            name === "data-shortcut-row" && control.shortcutRow === true,
        }
      : null,
});

const keydown = (key: string, control: { shortcutRow?: boolean } | null) => ({
  key,
  target: eventTarget(control),
});

describe("hasNativeActivation", () => {
  it("yields Enter and Space on an interactive control", () => {
    expect(hasNativeActivation(keydown("Enter", {}))).toBe(true);
    expect(hasNativeActivation(keydown(" ", {}))).toBe(true);
  });

  it("keeps shortcuts on a row's opted-in primary control", () => {
    expect(hasNativeActivation(keydown("Enter", { shortcutRow: true }))).toBe(
      false,
    );
    expect(hasNativeActivation(keydown(" ", { shortcutRow: true }))).toBe(false);
  });

  it("leaves other keys and non-interactive targets alone", () => {
    expect(hasNativeActivation(keydown("j", {}))).toBe(false);
    expect(hasNativeActivation(keydown("Enter", null))).toBe(false);
  });

  it("ignores targets without closest", () => {
    expect(
      hasNativeActivation({
        key: "Enter",
        target: {
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => true,
        },
      }),
    ).toBe(false);
  });
});
