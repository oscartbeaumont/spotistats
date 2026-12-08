import { Effect, Schema } from "effect";

/**
 * Sealing, hashing and signing for server-side secrets.
 *
 * Only WebCrypto is used: the worker and the vitest suite share this code, and
 * `crypto.subtle` is the one implementation both provide.
 */

/** AES-256 needs exactly this much key material. */
const tokenKeyBytes = 32;

/** GCM's recommended nonce size; 96 random bits never repeat in practice. */
const tokenIvBytes = 12;

/** Prefixes the stored value so a future scheme can be told apart from this one. */
const tokenVersion = "v1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const toBase64Url = (bytes: Uint8Array) => {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

/** Decodes unpadded base64url, returning `null` instead of throwing. */
const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> | null => {
  // `length % 4 === 1` cannot come from whole bytes, so `atob` would reject it.
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) return null;

  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");

  try {
    const binary = atob(padded);

    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
};

/**
 * Decodes the configured key.
 *
 * `TOKEN_ENCRYPTION_KEY` is documented as standard base64, but accepting the
 * url-safe alphabet too costs nothing and stops a copied secret from failing
 * with a puzzling error.
 */
const fromBase64 = (value: string): Uint8Array<ArrayBuffer> | null => {
  const normalized = value.trim().replaceAll("-", "+").replaceAll("_", "/");

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) return null;

  const unpadded = normalized.replace(/=+$/, "");

  if (unpadded.length % 4 === 1) return null;

  const padded = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, "=");

  try {
    const binary = atob(padded);

    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
};

/** The encryption key could not be read from its configured value. */
export class CryptoKeyInvalid extends Schema.TaggedError<
  CryptoKeyInvalid,
  { readonly brand: unique symbol }
>()("CryptoKeyInvalid", {
  /** Why the key was rejected. Never includes the key itself. */
  message: Schema.String,
}) {}

/**
 * WebCrypto rejected an operation it should have supported.
 *
 * Distinct from `CryptoKeyInvalid`: the configured key is fine, so this is a
 * platform fault rather than a misconfiguration. It is still a declared
 * failure, so callers can report it instead of crashing the isolate.
 */
export class CryptoOperationFailed extends Schema.TaggedError<
  CryptoOperationFailed,
  { readonly brand: unique symbol }
>()("CryptoOperationFailed", {
  message: Schema.String,
}) {}

/** The value was sealed with a scheme this build does not know. */
export class CryptoUnsupportedVersion extends Schema.TaggedError<
  CryptoUnsupportedVersion,
  { readonly brand: unique symbol }
>()("CryptoUnsupportedVersion", {
  version: Schema.String,
}) {}

/** The value is malformed, was tampered with, or was sealed with another key. */
export class CryptoDecryptFailed extends Schema.TaggedError<
  CryptoDecryptFailed,
  { readonly brand: unique symbol }
>()("CryptoDecryptFailed", {
  message: Schema.String,
}) {}

/**
 * Caches the imported key for the isolate.
 *
 * Keying the cache by the encoded value keeps tests and rotation honest: a
 * different secret imports its own key instead of silently reusing the first.
 */
let cachedTokenKey: {
  readonly encoded: string;
  readonly key: CryptoKey;
} | null = null;

const importTokenKey = (
  encoded: string,
): Effect.Effect<CryptoKey, CryptoKeyInvalid> =>
  Effect.gen(function* () {
    if (cachedTokenKey?.encoded === encoded) return cachedTokenKey.key;

    const bytes = fromBase64(encoded);

    if (bytes === null) {
      return yield* new CryptoKeyInvalid({
        message: "TOKEN_ENCRYPTION_KEY is not valid base64.",
      });
    }

    if (bytes.length !== tokenKeyBytes) {
      return yield* new CryptoKeyInvalid({
        message: `TOKEN_ENCRYPTION_KEY must decode to ${tokenKeyBytes} bytes; it decoded to ${bytes.length}.`,
      });
    }

    const key = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, [
          "encrypt",
          "decrypt",
        ]),
      catch: () =>
        new CryptoKeyInvalid({
          message: "TOKEN_ENCRYPTION_KEY could not be imported.",
        }),
    });

    cachedTokenKey = { encoded, key };

    return key;
  });

/**
 * Seals a token as `v1.<iv>.<ciphertext>`, both parts base64url.
 *
 * A fresh random IV goes into every value, so sealing the same token twice
 * never produces the same string.
 */
export const encryptToken = (
  encodedKey: string,
  plaintext: string,
): Effect.Effect<string, CryptoKeyInvalid | CryptoOperationFailed> =>
  Effect.gen(function* () {
    const key = yield* importTokenKey(encodedKey);
    const iv = crypto.getRandomValues(new Uint8Array(tokenIvBytes));
    const ciphertext = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          key,
          encoder.encode(plaintext),
        ),
      catch: () =>
        new CryptoOperationFailed({ message: "Could not seal the token." }),
    });

    return `${tokenVersion}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
  });

/**
 * Opens a value produced by {@link encryptToken}.
 *
 * Every failure is distinct: a wrong key or a flipped byte cannot be told
 * apart by AES-GCM itself, so both report `CryptoDecryptFailed`, while an
 * unknown prefix reports `CryptoUnsupportedVersion` so old rows can be
 * migrated instead of discarded.
 */
export const decryptToken = (
  encodedKey: string,
  token: string,
): Effect.Effect<
  string,
  CryptoKeyInvalid | CryptoUnsupportedVersion | CryptoDecryptFailed
> =>
  Effect.gen(function* () {
    const parts = token.split(".");

    if (parts.length !== 3) {
      return yield* new CryptoDecryptFailed({
        message: "Token is not in v1.<iv>.<ciphertext> form.",
      });
    }

    const [version = "", encodedIv = "", encodedCiphertext = ""] = parts;

    if (version !== tokenVersion) {
      return yield* new CryptoUnsupportedVersion({ version });
    }

    const iv = fromBase64Url(encodedIv);
    const ciphertext = fromBase64Url(encodedCiphertext);

    if (iv === null || ciphertext === null) {
      return yield* new CryptoDecryptFailed({
        message: "Token is not valid base64url.",
      });
    }

    if (iv.length !== tokenIvBytes) {
      return yield* new CryptoDecryptFailed({
        message: `Token IV must be ${tokenIvBytes} bytes.`,
      });
    }

    const key = yield* importTokenKey(encodedKey);
    const plaintext = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext),
      catch: () =>
        new CryptoDecryptFailed({
          message:
            "Token failed authentication; it was tampered with or sealed with another key.",
        }),
    });

    return decoder.decode(plaintext);
  });

/** SHA-256 as lowercase hex, the form session ids are stored in. */
export const sha256Hex = (
  value: string,
): Effect.Effect<string, CryptoOperationFailed> =>
  Effect.map(
    Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", encoder.encode(value)),
      catch: () =>
        new CryptoOperationFailed({ message: "Could not hash the value." }),
    }),
    (digest) => toHex(new Uint8Array(digest)),
  );

/** Random bytes as unpadded base64url, for session cookies and OAuth states. */
export const randomToken = (bytes = 32): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));

/** SHA-256 as unpadded base64url, the form PKCE's S256 challenge takes. */
export const sha256Base64Url = (
  value: string,
): Effect.Effect<string, CryptoOperationFailed> =>
  Effect.map(
    Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", encoder.encode(value)),
      catch: () =>
        new CryptoOperationFailed({ message: "Could not hash the value." }),
    }),
    (digest) => toBase64Url(new Uint8Array(digest)),
  );

/** Unpadded base64url of a UTF-8 string, for a signed payload. */
export const encodeBase64Url = (value: string): string =>
  toBase64Url(encoder.encode(value));

/** Decodes unpadded base64url to UTF-8, returning `null` instead of throwing. */
export const decodeBase64Url = (value: string): string | null => {
  const bytes = fromBase64Url(value);

  return bytes === null ? null : decoder.decode(bytes);
};

const importHmacKey = (
  secret: string,
): Effect.Effect<CryptoKey, CryptoKeyInvalid> =>
  Effect.tryPromise({
    try: () =>
      crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    catch: () =>
      new CryptoKeyInvalid({ message: "The HMAC key could not be imported." }),
  });

/** Signs a merge offer (or an OAuth state) with HMAC-SHA-256, base64url. */
export const hmacSign = (
  secret: string,
  payload: string,
): Effect.Effect<string, CryptoKeyInvalid | CryptoOperationFailed> =>
  Effect.gen(function* () {
    const key = yield* importHmacKey(secret);
    const signature = yield* Effect.tryPromise({
      try: () => crypto.subtle.sign("HMAC", key, encoder.encode(payload)),
      catch: () =>
        new CryptoOperationFailed({ message: "Could not sign the payload." }),
    });

    return toBase64Url(new Uint8Array(signature));
  });

/** Whether `signature` is this worker's HMAC for `payload`. */
export const hmacVerify = (
  secret: string,
  payload: string,
  signature: string,
): Effect.Effect<boolean, CryptoKeyInvalid | CryptoOperationFailed> =>
  Effect.map(hmacSign(secret, payload), (expected) =>
    constantTimeEqual(expected, signature),
  );

/**
 * Compares two strings without leaking where they first differ.
 *
 * The length check is not constant time, which is fine for fixed-size
 * signatures and state values: their length is public either way.
 */
export const constantTimeEqual = (left: string, right: string): boolean => {
  if (left.length !== right.length) return false;

  let difference = 0;

  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return difference === 0;
};
