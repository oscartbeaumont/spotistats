import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { errorMessage, stackWithoutPaths } from "./errors";

/** A tagged value that is not an `Error`, so only its tag can name it. */
class TaggedFailure extends Schema.TaggedClass<TaggedFailure, { readonly brand: unique symbol }>()(
  "UpstreamError",
  {},
) {}

const withStack = (stack: string) => {
  const error = new Error("boom");

  error.stack = stack;

  return error;
};

describe("stackWithoutPaths", () => {
  it("keeps the project-relative part of every frame", () => {
    const error = withStack(
      [
        "Error: boom",
        "    at render (/Users/oscar/gh/project/src/lib/errors.ts:10:5)",
        "    at run (file:///workspace/node_modules/pkg/index.js:3:4)",
        "    at main (/home/ci/project/src/main.ts:1:2)",
      ].join("\n"),
    );

    expect(stackWithoutPaths(error)).toBe(
      [
        "Error: boom",
        "    at render (src/lib/errors.ts:10:5)",
        "    at run (node_modules/pkg/index.js:3:4)",
        "    at main (src/main.ts:1:2)",
      ].join("\n"),
    );
  });

  it("still drops the home folder from paths outside src", () => {
    expect(
      stackWithoutPaths(
        withStack("Error: boom\n    at main (/Users/oscar/scripts/tool.ts:1:2)"),
      ),
    ).toBe("Error: boom\n    at main (scripts/tool.ts:1:2)");
  });

  it("does not backtrack over a long path with no project segment", () => {
    // A segment must not be allowed to span a separator: the old pattern let
    // each segment end in "/", so every split of a non-matching path was a
    // candidate and the match went exponential. Forty-eight segments would
    // take hours; the corrected pattern settles on the first pass.
    const deep = "folder/".repeat(48);
    const error = withStack(
      `Error: boom\n    at main (/Users/oscar/${deep}file.ts:1:2)`,
    );

    expect(stackWithoutPaths(error)).toBe(
      `Error: boom\n    at main (${deep}file.ts:1:2)`,
    );
  });

  it("is null when the value has no stack", () => {
    expect(stackWithoutPaths(new Error())).toContain("Error");
    expect(stackWithoutPaths(withStack(""))).toBeNull();
    expect(stackWithoutPaths("plain")).toBeNull();
    expect(stackWithoutPaths(null)).toBeNull();
  });
});

describe("errorMessage", () => {
  it("reads the message off an Error", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("falls back to a tagged error's tag", () => {
    expect(errorMessage(new TaggedFailure({}))).toBe("UpstreamError");
  });

  it("stringifies anything else", () => {
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(42)).toBe("42");
  });
});
