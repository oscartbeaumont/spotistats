import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { decodeBase64Url } from "../../crypto";
import {
  appleDeveloperToken,
  clearDeveloperTokenCache,
  developerTokenCacheTtlMs,
  developerTokenLifetimeSeconds,
  developerTokenRefreshWindowMs,
  pemToPkcs8,
  signEs256Jwt,
  type AppleDeveloperTokenConfig,
} from "./developerToken";
import {
  base64UrlBytes,
  generateAppleKeyPair,
  type AppleTestKey,
} from "./testSupport";

const key: AppleTestKey = await generateAppleKeyPair();

const config = (privateKey = key.privateKeyPem): AppleDeveloperTokenConfig => ({
  teamId: "TEAM123456",
  keyId: "KEY7890123",
  privateKey,
});

interface JwtHeader {
  readonly alg: string;
  readonly kid?: string;
  readonly typ?: string;
}

interface JwtPayload {
  readonly iss: string;
  readonly iat: number;
  readonly exp: number;
}

interface DecodedJwt {
  readonly header: JwtHeader;
  readonly payload: JwtPayload;
  readonly signature: Uint8Array<ArrayBuffer>;
  readonly signingInput: string;
}

const decodeJwt = (token: string): DecodedJwt => {
  const [encodedHeader = "", encodedPayload = "", encodedSignature = ""] =
    token.split(".");
  const headerText = decodeBase64Url(encodedHeader);
  const payloadText = decodeBase64Url(encodedPayload);

  if (headerText === null || payloadText === null) {
    throw new Error("The token is not base64url");
  }

  return {
    header: JSON.parse(headerText) as JwtHeader,
    payload: JSON.parse(payloadText) as JwtPayload,
    signature: base64UrlBytes(encodedSignature),
    signingInput: `${encodedHeader}.${encodedPayload}`,
  };
};

afterEach(() => clearDeveloperTokenCache());

describe("signEs256Jwt", () => {
  it("signs a header and claims Apple accepts", async () => {
    const at = Date.UTC(2026, 0, 1);
    const issued = await Effect.runPromise(signEs256Jwt(config(), at));
    const decoded = decodeJwt(issued.token);

    expect(decoded.header).toEqual({
      alg: "ES256",
      kid: "KEY7890123",
      typ: "JWT",
    });
    expect(decoded.payload).toEqual({
      iss: "TEAM123456",
      iat: Math.floor(at / 1000),
      exp: Math.floor(at / 1000) + developerTokenLifetimeSeconds,
    });
    expect(issued.expiresAtMs).toBe(
      (Math.floor(at / 1000) + developerTokenLifetimeSeconds) * 1000,
    );
  });

  it("produces a signature the matching public key verifies", async () => {
    const issued = await Effect.runPromise(
      signEs256Jwt(config(), Date.UTC(2026, 0, 1)),
    );
    const decoded = decodeJwt(issued.token);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key.publicKey,
      decoded.signature,
      new TextEncoder().encode(decoded.signingInput),
    );

    expect(valid).toBe(true);
  });

  it("fails with a declared error for a key that is not a PEM", async () => {
    const result = await Effect.runPromiseExit(
      signEs256Jwt(config("not a key"), Date.UTC(2026, 0, 1)),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(JSON.stringify(result.cause)).toContain("AppleKeyInvalid");
    }
  });
});

describe("appleDeveloperToken", () => {
  it("reuses a cached token for the same key", async () => {
    const at = Date.UTC(2026, 0, 1);
    const first = await Effect.runPromise(appleDeveloperToken(config(), () => at));
    const second = await Effect.runPromise(appleDeveloperToken(config(), () => at + 1_000));

    expect(second.token).toBe(first.token);
  });

  it("re-signs after the in-memory cache's twelve hours", async () => {
    const at = Date.UTC(2026, 0, 1);
    const first = await Effect.runPromise(appleDeveloperToken(config(), () => at));
    const later = at + developerTokenCacheTtlMs;
    const second = await Effect.runPromise(
      appleDeveloperToken(config(), () => later),
    );

    expect(second.token).not.toBe(first.token);
    expect(decodeJwt(second.token).payload.iat).toBe(Math.floor(later / 1000));
  });

  it("re-signs once the token is within a week of expiry", async () => {
    const at = Date.UTC(2026, 0, 1);
    const first = await Effect.runPromise(appleDeveloperToken(config(), () => at));
    const nearExpiry =
      at + developerTokenLifetimeSeconds * 1000 - developerTokenRefreshWindowMs + 1_000;
    const second = await Effect.runPromise(
      appleDeveloperToken(config(), () => nearExpiry),
    );

    expect(second.token).not.toBe(first.token);
    expect(decodeJwt(second.token).payload.iat).toBe(Math.floor(nearExpiry / 1000));
  });

  it("imports a new key rather than reusing the previous one", async () => {
    const other = await generateAppleKeyPair();
    const at = Date.UTC(2026, 0, 1);
    const first = await Effect.runPromise(appleDeveloperToken(config(), () => at));
    const second = await Effect.runPromise(
      appleDeveloperToken(config(other.privateKeyPem), () => at),
    );

    expect(second.token).not.toBe(first.token);
  });
});

describe("pemToPkcs8", () => {
  it("accepts PEM armour and bare base64", () => {
    const bytes = pemToPkcs8(key.privateKeyPem);
    const bare = pemToPkcs8(
      key.privateKeyPem
        .replaceAll("-----BEGIN PRIVATE KEY-----", "")
        .replaceAll("-----END PRIVATE KEY-----", ""),
    );

    expect(bytes).not.toBeNull();
    expect(bare).toEqual(bytes);
  });

  it("accepts a secret whose newlines were stored as literal backslash-n", () => {
    const escaped = key.privateKeyPem.replaceAll("\n", String.raw`\n`);

    expect(pemToPkcs8(escaped)).toEqual(pemToPkcs8(key.privateKeyPem));
  });
});
