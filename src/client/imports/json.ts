import { asRecord, UnsupportedFormatError, type JsonRecord } from "./format";

/**
 * Streams the objects of a top-level JSON array without holding the file.
 *
 * Spotify's extended history and a Google Takeout export are both one large
 * array of objects. `JSON.parse` on a 100 MB file needs the string and the
 * parsed tree at once, so this scanner walks chunks and yields one raw object
 * at a time; the caller parses and validates that object, and memory stays
 * proportional to the largest row rather than the file.
 *
 * It tracks string and escape state so braces inside a song title cannot end a
 * row. A row that is not valid JSON is the caller's to skip; a file that is not
 * an array, or that ends mid-row, is a format error.
 */
export async function* jsonArrayObjects(
  chunks: AsyncIterable<string>,
): AsyncGenerator<string> {
  let started = false;
  let element: string[] | null = null;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for await (const chunk of chunks) {
    for (let index = 0; index < chunk.length; index += 1) {
      const character = chunk[index];

      if (character === undefined) continue;

      if (!started) {
        if (character === "[") {
          started = true;
          continue;
        }

        if (/\s/.test(character)) continue;

        throw new UnsupportedFormatError(
          "Expected a JSON array of plays at the start of the file.",
        );
      }

      if (element === null) {
        if (character === "]") return;
        if (character === "," || /\s/.test(character)) continue;

        if (character !== "{") {
          throw new UnsupportedFormatError(
            "Expected an array of JSON objects.",
          );
        }

        element = [character];
        depth = 1;
        inString = false;
        escaped = false;
        continue;
      }

      element.push(character);

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (character === "\\") {
          escaped = true;
        } else if (character === '"') {
          inString = false;
        }

        continue;
      }

      if (character === '"') {
        inString = true;
        continue;
      }

      if (character === "{" || character === "[") {
        depth += 1;
        continue;
      }

      if (character === "}" || character === "]") {
        depth -= 1;

        if (depth === 0) {
          yield element.join("");
          element = null;
          inString = false;
          escaped = false;
        }
      }
    }
  }

  if (element !== null) {
    throw new UnsupportedFormatError(
      "The JSON file ended in the middle of a row.",
    );
  }
}

/** Parses one raw object, returning null for a row with broken JSON. */
export const parseObject = (raw: string): JsonRecord | null => {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
};
