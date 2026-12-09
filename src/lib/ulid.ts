/**
 * Monotonic ULIDs.
 *
 * Account, identity, session and job ids are ULIDs: 48 bits of millisecond
 * timestamp followed by 80 bits of randomness, written in Crockford base32 so
 * they sort as plain strings. Two ids made in the same millisecond would sort
 * randomly, so the generator carries the random half forward: a later id
 * always sorts after an earlier one, even if the clock steps back.
 */

/** Crockford base32: no I, L, O or U, so ids cannot spell ambiguous words. */
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const timeLength = 10;
const randomBytes = 10;
const maxTime = 2 ** 48 - 1;

let previousTime: number | null = null;
let random = new Uint8Array(randomBytes);

const encodeTime = (time: number): string => {
  let remaining = time;
  let encoded = "";

  for (let index = 0; index < timeLength; index += 1) {
    encoded = alphabet.charAt(remaining % 32) + encoded;
    remaining = Math.floor(remaining / 32);
  }

  return encoded;
};

/** 80 bits become exactly 16 characters; five bits at a time, big endian. */
const encodeRandom = (bytes: Uint8Array): string => {
  let encoded = "";
  let buffer = 0;
  let bits = 0;

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      bits -= 5;
      encoded += alphabet.charAt((buffer >>> bits) & 31);
    }

    buffer &= (1 << bits) - 1;
  }

  return encoded;
};

const increment = (bytes: Uint8Array): boolean => {
  for (let index = bytes.length - 1; index >= 0; index -= 1) {
    const value = bytes[index] ?? 0;

    if (value < 0xff) {
      bytes[index] = value + 1;

      return true;
    }

    bytes[index] = 0;
  }

  return false;
};

/** Mints the next id. Call it once per row; the result is safe as a key. */
export const ulid = (): string => {
  const now = Math.min(Date.now(), maxTime);

  if (previousTime === null || now > previousTime) {
    previousTime = now;
    random = crypto.getRandomValues(new Uint8Array(randomBytes));
  } else if (!increment(random)) {
    // 2^80 ids inside one millisecond is not reachable in practice; taking
    // the next millisecond anyway keeps the guarantee instead of throwing.
    previousTime = Math.min(previousTime + 1, maxTime);
    random = new Uint8Array(randomBytes);
  }

  return encodeTime(previousTime) + encodeRandom(random);
};
