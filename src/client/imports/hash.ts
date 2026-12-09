/**
 * A stable, synchronous hash for a play's identity.
 *
 * A file import has no upstream id for a play, and re-uploading the same export
 * must insert nothing, so the id is derived from the source, the track and the
 * timestamp. Two 32-bit FNV-1a passes with different constants give 64 bits,
 * which makes a collision inside one person's library vanishingly unlikely
 * while staying cheap enough to hash a million rows in the Worker.
 */
const hash32 = (input: string, seed: number, prime: number): number => {
  let hash = seed;

  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), prime);
  }

  return hash >>> 0;
};

const hex = (value: number): string => value.toString(16).padStart(8, "0");

/** Joins the parts with a separator no field can contain, then hashes them. */
export const stableHash = (...parts: readonly (string | number)[]): string => {
  const input = parts.join("\u001f");

  return (
    hex(hash32(input, 0x811c9dc5, 0x01000193)) +
    hex(hash32(input, 0x9e3779b9, 0x85ebca77))
  );
};
