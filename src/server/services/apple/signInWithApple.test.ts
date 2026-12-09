import { Effect, type Exit } from "effect";
import { describe, expect, it } from "vitest";

import { encodeBase64Url } from "../../crypto";
import type { AppleJwk } from "./schemas";
import {
  appleAuthorizeUrl,
  appleIdentity,
  appleRefreshRequestBody,
  appleTokenRequestBody,
  verifyAppleIdToken,
  type AppleSignInConfig,
} from "./signInWithApple";

const encoder = new TextEncoder();

interface SigningKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly jwk: AppleJwk;
}

const generateSigningKey = async (kid = "apple-key-1"): Promise<SigningKey> => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);

  return {
    kid,
    privateKey: pair.privateKey,
    jwk: {
      kty: "RSA",
      kid,
      n: jwk.n ?? "",
      e: jwk.e ?? "",
      alg: "RS256",
      use: "sig",
    },
  };
};

const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

interface JwtHeader {
  readonly alg: string;
  readonly kid: string;
  readonly typ?: string;
}

interface AppleTestClaims {
  readonly iss: string;
  readonly aud: string;
  readonly sub: string;
  readonly exp: number;
  readonly iat?: number;
  readonly email?: string | null;
  readonly email_verified?: boolean | string;
  readonly is_private_email?: boolean | string;
}

const signJwt = async (
  key: SigningKey,
  claims: AppleTestClaims,
  header: JwtHeader = {
    alg: "RS256",
    kid: key.kid,
    typ: "JWT",
  },
): Promise<string> => {
  const signingInput = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key.privateKey,
    encoder.encode(signingInput),
  );

  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
};

const signingKey = await generateSigningKey();

const now = 1_800_000_000_000;

const config: AppleSignInConfig = {
  clientId: "com.spotistats.web",
  clientSecret: "signed-client-secret.jwt",
};

const claims = (overrides: Partial<AppleTestClaims> = {}): AppleTestClaims => ({
  iss: "https://appleid.apple.com",
  aud: "com.spotistats.web",
  sub: "apple-user-1",
  exp: Math.floor(now / 1000) + 300,
  iat: Math.floor(now / 1000),
  email: "ada@privaterelay.appleid.com",
  email_verified: "true",
  is_private_email: "true",
  ...overrides,
});

const verify = (token: string, jwks: ReadonlyArray<AppleJwk> = [signingKey.jwk]) =>
  Effect.runPromiseExit(verifyAppleIdToken(token, config, jwks, now));

const failureReason = (exit: Exit.Exit<unknown, unknown>): string | null => {
  if (exit._tag === "Success") return null;

  const rendered = JSON.stringify(exit.cause);

  return rendered;
};

describe("appleAuthorizeUrl", () => {
  it("builds Apple's form_post authorize URL with the requested scopes", () => {
    const url = new URL(
      appleAuthorizeUrl(config, {
        state: "state-123",
        redirectUri: "https://spotistats.test/api/auth/apple-music/callback",
        scopes: ["name", "email"],
      }),
    );

    expect(url.origin).toBe("https://appleid.apple.com");
    expect(url.pathname).toBe("/auth/authorize");
    expect(url.searchParams.get("client_id")).toBe("com.spotistats.web");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("response_mode")).toBe("form_post");
    expect(url.searchParams.get("scope")).toBe("name email");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://spotistats.test/api/auth/apple-music/callback",
    );
  });

  it("omits an empty scope instead of sending a blank parameter", () => {
    const url = new URL(
      appleAuthorizeUrl(config, {
        state: "state-123",
        redirectUri: "https://spotistats.test/callback",
        scopes: [],
      }),
    );

    expect(url.searchParams.has("scope")).toBe(false);
  });
});

describe("Apple token request bodies", () => {
  it("sends the code exchange fields Apple expects", () => {
    const body = appleTokenRequestBody(config, {
      code: "authorization-code",
      redirectUri: "https://spotistats.test/callback",
    });

    expect(body.get("client_id")).toBe("com.spotistats.web");
    expect(body.get("client_secret")).toBe("signed-client-secret.jwt");
    expect(body.get("code")).toBe("authorization-code");
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("redirect_uri")).toBe("https://spotistats.test/callback");
  });

  it("sends a refresh grant with the stored token", () => {
    const body = appleRefreshRequestBody(config, "refresh-token");

    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("refresh-token");
  });
});

describe("verifyAppleIdToken", () => {
  it("returns the verified identity claims", async () => {
    const token = await signJwt(signingKey, claims());
    const result = await verify(token);

    expect(result._tag).toBe("Success");
    if (result._tag === "Success") {
      expect(result.value).toEqual({
        sub: "apple-user-1",
        email: "ada@privaterelay.appleid.com",
        emailVerified: true,
        isPrivateEmail: true,
      });
    }
  });

  it("rejects a token whose payload was changed after signing", async () => {
    const token = await signJwt(signingKey, claims());
    const [header = "", , signature = ""] = token.split(".");
    const tampered = `${header}.${encodeBase64Url(JSON.stringify(claims({ sub: "someone-else" })))}.${signature}`;
    const result = await verify(tampered);

    expect(failureReason(result)).toContain("signature is invalid");
  });

  it("rejects a token issued for another application", async () => {
    const token = await signJwt(signingKey, claims({ aud: "com.example.other" }));
    const result = await verify(token);

    expect(failureReason(result)).toContain("another application");
  });

  it("rejects a token issued by another provider", async () => {
    const token = await signJwt(signingKey, claims({ iss: "https://example.test" }));
    const result = await verify(token);

    expect(failureReason(result)).toContain("another service");
  });

  it("rejects an expired token", async () => {
    const token = await signJwt(
      signingKey,
      claims({ exp: Math.floor(now / 1000) - 1 }),
    );
    const result = await verify(token);

    expect(failureReason(result)).toContain("expired");
  });

  it("reports an unknown key so the caller can refetch Apple's keys", async () => {
    const other = await generateSigningKey("rotated-key");
    const token = await signJwt(other, claims());
    const result = await verify(token);

    expect(failureReason(result)).toContain("unknown-key");
  });

  it("rejects a token that is not RS256", async () => {
    const token = await signJwt(signingKey, claims(), {
      alg: "HS256",
      kid: signingKey.kid,
    });
    const result = await verify(token);

    expect(failureReason(result)).toContain("RS256");
  });

  it("rejects a malformed token", async () => {
    const result = await verify("not-a-jwt");

    expect(failureReason(result)).toContain("not a JWT");
  });
});

describe("appleIdentity", () => {
  it("maps Apple's claims without inventing a display name", () => {
    expect(
      appleIdentity({
        sub: "apple-user-1",
        email: "ada@example.test",
        emailVerified: true,
        isPrivateEmail: false,
      }),
    ).toEqual({
      externalUserId: "apple-user-1",
      displayName: null,
      email: "ada@example.test",
      emailVerified: true,
      avatarUrl: null,
    });
  });
});
