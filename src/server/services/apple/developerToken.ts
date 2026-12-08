import { Effect, Schema } from "effect";

import { encodeBase64Url } from "../../crypto";

/**
 * MusicKit developer tokens (T15).
 *
 * Apple Music's API needs two credentials: this developer token, which proves
 * the application, and the user's Music User Token. The developer token is an
 * ES256 JWT signed with the app's MusicKit private key (`.p8`, PKCS#8, P-256)
 * and is valid for at most six months. Apple's limit is 15777000 seconds; 180
 * days leaves a margin, and a token is re-signed when it comes within a week of
 * expiry so a request never fails because a long-lived Worker isolate cached
 * one for too long.
 */

/** Apple's maximum is six months; 180 days stays inside it. */
export const developerTokenLifetimeSeconds = 180 * 24 * 60 * 60;

/** Re-sign once a token is closer than this to expiry. */
export const developerTokenRefreshWindowMs = 7 * 24 * 60 * 60 * 1000;

/**
 * The longest a signed token is reused in memory. Signing is cheap, but a
 * Worker isolate can live for hours, and a token that is cached without a
 * bound is one more credential that outlives the request that minted it.
 */
export const developerTokenCacheTtlMs = 12 * 60 * 60 * 1000;

const encoder = new TextEncoder();

/** The private key is not a PEM, or the platform cannot import it. */
export class AppleKeyInvalid extends Schema.TaggedError<
  AppleKeyInvalid,
  { readonly brand: unique symbol }
>()("AppleKeyInvalid", {
  message: Schema.String,
}) {}

/** WebCrypto refused to sign with a key that imported successfully. */
export class AppleSigningFailed extends Schema.TaggedError<
  AppleSigningFailed,
  { readonly brand: unique symbol }
>()("AppleSigningFailed", {
  message: Schema.String,
}) {}

export type AppleDeveloperTokenError = AppleKeyInvalid | AppleSigningFailed;

export interface AppleDeveloperTokenConfig {
  readonly teamId: string;
  readonly keyId: string;
  /** The `.p8` contents, with or without PEM headers. */
  readonly privateKey: string;
}

export interface IssuedDeveloperToken {
  readonly token: string;
  /** Milliseconds since the epoch, from the JWT's `exp`. */
  readonly expiresAtMs: number;
}

const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> | null => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const unpadded = normalized.replace(/=+$/, "");

  if (!/^[A-Za-z0-9+/]*$/.test(unpadded)) return null;
  if (unpadded.length % 4 === 1) return null;

  const padded = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, "=");

  try {
    const binary = atob(padded);

    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
};

/**
 * Decodes a PEM private key.
 *
 * Cloudflare secrets are often copied with literal `\\n` sequences rather
 * than real newlines, so both are accepted. Missing PEM armour is tolerated
 * because the binding is documented as the key's contents.
 */
export const pemToPkcs8 = (pem: string): Uint8Array<ArrayBuffer> | null => {
  const body = pem
    .replaceAll(String.raw`\n`, "\n")
    .replaceAll(/-----BEGIN [^-]+-----/g, "")
    .replaceAll(/-----END [^-]+-----/g, "")
    .replaceAll(/\s/g, "");

  if (body === "") return null;

  return decodeBase64(body);
};

const importPrivateKey = (
  pem: string,
): Effect.Effect<CryptoKey, AppleKeyInvalid> =>
  Effect.gen(function* () {
    const bytes = pemToPkcs8(pem);

    if (bytes === null) {
      return yield* new AppleKeyInvalid({
        message: "APPLE_PRIVATE_KEY is not a valid PEM private key.",
      });
    }

    return yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey(
          "pkcs8",
          bytes,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["sign"],
        ),
      catch: () =>
        new AppleKeyInvalid({
          message: "APPLE_PRIVATE_KEY could not be imported as a P-256 key.",
        }),
    });
  });

const importKeyCache = new Map<string, CryptoKey>();

/**
 * Imports a key once per isolate. Keyed by the PEM itself, so a test or a key
 * rotation with different material imports its own key.
 */
const cachedPrivateKey = (
  pem: string,
): Effect.Effect<CryptoKey, AppleKeyInvalid> => {
  const cached = importKeyCache.get(pem);

  if (cached !== undefined) return Effect.succeed(cached);

  return importPrivateKey(pem).pipe(
    Effect.tap((key) =>
      Effect.sync(() => {
        importKeyCache.set(pem, key);
      }),
    ),
  );
};

/**
 * Signs an ES256 JWT.
 *
 * WebCrypto's ECDSA signatures are the raw 64-byte `r || s` form JWS expects,
 * not the DER encoding some other runtimes produce.
 */
export const signEs256Jwt = (
  config: AppleDeveloperTokenConfig,
  nowMs: number,
): Effect.Effect<IssuedDeveloperToken, AppleDeveloperTokenError> =>
  Effect.gen(function* () {
    const key = yield* cachedPrivateKey(config.privateKey);
    const issuedAt = Math.floor(nowMs / 1000);
    const expiresAt = issuedAt + developerTokenLifetimeSeconds;

    const header = {
      alg: "ES256",
      kid: config.keyId,
      typ: "JWT",
    } as const;

    const payload = {
      iss: config.teamId,
      iat: issuedAt,
      exp: expiresAt,
    };

    const signingInput = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(payload))}`;

    const signature = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          encoder.encode(signingInput),
        ),
      catch: (cause) =>
        new AppleSigningFailed({
          message: `Apple developer token signing failed: ${String(cause)}`,
        }),
    });

    return {
      token: `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`,
      expiresAtMs: expiresAt * 1000,
    };
  });

/** One cached token per isolate. The app has one MusicKit key. */
let cachedToken: {
  readonly cacheKey: string;
  readonly token: string;
  readonly expiresAtMs: number;
  readonly issuedAtMs: number;
} | null = null;

const tokenCacheKey = (config: AppleDeveloperTokenConfig): string =>
  `${config.teamId}:${config.keyId}:${config.privateKey}`;

/** Clears the cache; tests use it so one case cannot leak into another. */
export const clearDeveloperTokenCache = (): void => {
  cachedToken = null;
  importKeyCache.clear();
};

/**
 * A developer token, reusing the cached one until it is within a week of
 * expiry. A failed signing attempt clears nothing: the next call retries
 * against the same configuration.
 */
export const appleDeveloperToken = (
  config: AppleDeveloperTokenConfig,
  now: () => number = Date.now,
): Effect.Effect<IssuedDeveloperToken, AppleDeveloperTokenError> =>
  Effect.gen(function* () {
    const at = now();
    const cacheKey = tokenCacheKey(config);

    if (
      cachedToken !== null &&
      cachedToken.cacheKey === cacheKey &&
      at - cachedToken.issuedAtMs < developerTokenCacheTtlMs &&
      cachedToken.expiresAtMs - at > developerTokenRefreshWindowMs
    ) {
      return {
        token: cachedToken.token,
        expiresAtMs: cachedToken.expiresAtMs,
      };
    }

    const issued = yield* signEs256Jwt(config, at);

    cachedToken = {
      cacheKey,
      token: issued.token,
      expiresAtMs: issued.expiresAtMs,
      issuedAtMs: at,
    };

    return issued;
  });
