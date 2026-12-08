import { Option, Predicate, Schema } from "effect";

/**
 * A stack path with its absolute prefix removed: `/Users/name/project/src/`
 * and `file:///workspace/` become plain `src/` (or `node_modules/`). A
 * crash report should not carry the machine's directory layout.
 */
const PROJECT_PATH =
  /(?:file:\/\/)?(?:\/[^\s()/]+)*?\/((?:src|node_modules)\/[^\s()]+)/g;

/** The user's home on macOS or Linux, at the start of a stack path. */
const HOME_PREFIX = /(?:file:\/\/)?\/(?:Users|home)\/[^/\s()]+\//g;

const Messaged = Schema.Struct({ message: Schema.String });

/** A tagged error's `_tag`, when the thrown value carries one. */
const taggedName = (cause: unknown): string | null => {
  if (!Predicate.hasProperty(cause, "_tag")) return null;

  return Schema.is(Schema.String)(cause._tag) ? cause._tag : null;
};

/**
 * Reads a human-readable message off a thrown value.
 *
 * A thrown value is an arbitrary error cause, so it arrives as `unknown` and is
 * decoded here before use: `Error` first, then a `message`, then a tagged
 * error's `_tag`, and finally its string form.
 */
export function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;

  const messaged = Option.getOrNull(Schema.decodeUnknownOption(Messaged)(cause));

  if (messaged !== null) return messaged.message;

  return taggedName(cause) ?? String(cause);
}

/** The stack of a thrown `Error` without absolute path prefixes, or null. */
export function stackWithoutPaths(cause: unknown): string | null {
  const stack = cause instanceof Error ? cause.stack : undefined;

  if (stack === undefined || stack === "") return null;

  return stack.replaceAll(PROJECT_PATH, "$1").replaceAll(HOME_PREFIX, "");
}
