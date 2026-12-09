import { Effect, Option, Schema } from "effect";

import { decodeBase64Url } from "../../crypto";
import type { ServiceIdentity } from "../MusicService";
import {
  AppleIdTokenClaims,
  type AppleJwk,
} from "./schemas";

/**
 * Sign in with Apple (T15, ARCHITECTURE §5).
 *
 * Apple is the identity provider and MusicKit is the music authorisation, so
 * these are two different credentials. This module covers the first: the
 * authorize redirect, the code exchange, and validating the `id_token`
 * against Apple's published keys. The Music User Token arrives later from
 * MusicKit JS and is handled by the service and its route.
 *
 * Apple posts its callback as a cross-site form (`response_mode=form_post`),
 * which T11 replays as a same-origin GET before calling us.
 */

export const appleIssuer = "https://appleid.apple.com";
export const appleAuthorizeEndpoint = `${appleIssuer}/auth/authorize`;
export const appleTokenEndpoint = `${appleIssuer}/auth/token`;
export const appleJwksUrl = `${appleIssuer}/auth/keys`;

const encoder = new TextEncoder();

/** The token is not one this build can trust. */
export class AppleIdentityInvalid extends Schema.TaggedError<
  AppleIdentityInvalid,
  { readonly brand: unique symbol }
>()("AppleIdentityInvalid", {
  reason: Schema.String,
}) {}

export interface AppleSignInConfig {
  /** The Sign in with Apple service identifier (the app's client id). */
  readonly clientId: string;
  /** The pre-generated ES256 client secret Apple's token endpoint expects. */
  readonly clientSecret: string;
}

export interface AppleAuthorizeRequest {
  readonly state: string;
  readonly redirectUri: string;
  readonly scopes: readonly string[];
}

/** The absolute URL the browser is sent to for Sign in with Apple. */
export const appleAuthorizeUrl = (
  config: AppleSignInConfig,
  request: AppleAuthorizeRequest,
): string => {
  const url = new URL(appleAuthorizeEndpoint);

  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", request.redirectUri);
  url.searchParams.set("response_type", "code");
  // form_post is required for the name/email scopes; T11 replays it as a GET.
  url.searchParams.set("response_mode", "form_post");
  url.searchParams.set("state", request.state);

  if (request.scopes.length > 0) {
    url.searchParams.set("scope", request.scopes.join(" "));
  }

  return url.toString();
};

/** The form body for a code exchange. */
export const appleTokenRequestBody = (
  config: AppleSignInConfig,
  request: { readonly code: string; readonly redirectUri: string },
): URLSearchParams =>
  new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: request.code,
    grant_type: "authorization_code",
    redirect_uri: request.redirectUri,
  });

/**
 * The form body for a refresh.
 *
 * The Music User Token cannot be refreshed; this refreshes the Sign in with
 * Apple identity token only. After MusicKit's token is stored the row has no
 * access expiry, so this path is not used for Apple Music calls.
 */
export const appleRefreshRequestBody = (
  config: AppleSignInConfig,
  refreshToken: string,
): URLSearchParams =>
  new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

const decodeBase64UrlBytes = (value: string): Uint8Array<ArrayBuffer> | null => {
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

const JwtHeader = Schema.Struct({
  alg: Schema.String,
  kid: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodeJson = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  text: string,
): Option.Option<S["Type"]> => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return Option.none();
  }

  return Schema.decodeUnknownOption(schema)(parsed);
};

/** The three parts of a compact JWS, or null when the shape is wrong. */
export const splitJwt = (token: string) => {
  const parts = token.split(".");

  if (parts.length !== 3) return null;

  const [encodedHeader = "", encodedPayload = "", encodedSignature = ""] = parts;

  return { encodedHeader, encodedPayload, encodedSignature };
};

/** What an `id_token` says, once it has been verified. */
export interface AppleIdentityClaims {
  readonly sub: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly isPrivateEmail: boolean;
}

const importedKeys = new Map<string, CryptoKey>();

/** Clears imported Apple public keys; tests use it between cases. */
export const clearAppleJwksKeyCache = (): void => {
  importedKeys.clear();
};

const importApplePublicKey = (
  jwk: AppleJwk,
): Effect.Effect<CryptoKey, AppleIdentityInvalid> => {
  const cacheKey = `${jwk.kid}:${jwk.n}:${jwk.e}`;
  const cached = importedKeys.get(cacheKey);

  if (cached !== undefined) return Effect.succeed(cached);

  return Effect.tryPromise({
    try: () =>
      crypto.subtle.importKey(
        "jwk",
        {
          kty: "RSA",
          n: jwk.n,
          e: jwk.e,
          alg: "RS256",
          ext: true,
        },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      ),
    catch: () =>
      new AppleIdentityInvalid({
        reason: "Apple's signing key could not be imported.",
      }),
  }).pipe(
    Effect.tap((key) =>
      Effect.sync(() => {
        importedKeys.set(cacheKey, key);
      }),
    ),
  );
};

const normaliseBooleanClaim = (
  value: boolean | string | null | undefined,
): boolean => value === true || value === "true";

/**
 * Validates an Apple `id_token` against Apple's JWKS.
 *
 * The signature is checked before any claim is trusted, and the issuer,
 * audience and expiry are then checked against this app. An unknown `kid`
 * reports `unknown-key` so the caller can refetch the key set once (Apple
 * rotates keys), rather than treating a rotation as a bad sign-in.
 */
export const verifyAppleIdToken = (
  token: string,
  config: AppleSignInConfig,
  jwks: ReadonlyArray<AppleJwk>,
  nowMs: number,
): Effect.Effect<AppleIdentityClaims, AppleIdentityInvalid> =>
  Effect.gen(function* () {
    const parts = splitJwt(token);

    if (parts === null) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token is not a JWT.",
      });
    }

    const headerText = decodeBase64Url(parts.encodedHeader);
    const payloadText = decodeBase64Url(parts.encodedPayload);

    if (headerText === null || payloadText === null) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token is not valid base64url.",
      });
    }

    const header = decodeJson(JwtHeader, headerText);

    if (Option.isNone(header) || header.value.alg !== "RS256") {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token is not signed with RS256.",
      });
    }

    const kid = header.value.kid ?? null;

    if (kid === null || kid === "") {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token has no key id.",
      });
    }

    const jwk = jwks.find((candidate) => candidate.kid === kid);

    if (jwk === undefined) {
      return yield* new AppleIdentityInvalid({ reason: "unknown-key" });
    }

    const key = yield* importApplePublicKey(jwk);
    const signature = decodeBase64UrlBytes(parts.encodedSignature);

    if (signature === null) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token signature is not valid base64url.",
      });
    }

    const valid = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.verify(
          { name: "RSASSA-PKCS1-v1_5" },
          key,
          signature,
          encoder.encode(`${parts.encodedHeader}.${parts.encodedPayload}`),
        ),
      catch: () =>
        new AppleIdentityInvalid({
          reason: "The Apple identity token signature could not be checked.",
        }),
    });

    if (!valid) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token signature is invalid.",
      });
    }

    const claims = decodeJson(AppleIdTokenClaims, payloadText);

    if (Option.isNone(claims)) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token claims are not recognised.",
      });
    }

    const value = claims.value;

    if (value.iss !== appleIssuer) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token was issued by another service.",
      });
    }

    if (value.aud !== config.clientId) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token was issued for another application.",
      });
    }

    if (value.exp * 1000 <= nowMs) {
      return yield* new AppleIdentityInvalid({
        reason: "The Apple identity token has expired.",
      });
    }

    return {
      sub: value.sub,
      email: value.email ?? null,
      emailVerified: normaliseBooleanClaim(value.email_verified),
      isPrivateEmail: normaliseBooleanClaim(value.is_private_email),
    };
  });

/** The Spotistats identity Apple's claims describe. */
export const appleIdentity = (claims: AppleIdentityClaims): ServiceIdentity => ({
  externalUserId: claims.sub,
  // Apple only sends the person's name in the first authorization response's
  // `user` form field, which the generic callback does not preserve. The email
  // local part is the account name fallback (ARCHITECTURE §5).
  displayName: null,
  email: claims.email,
  emailVerified: claims.emailVerified,
  avatarUrl: null,
});

