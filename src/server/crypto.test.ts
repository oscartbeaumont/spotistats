import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  constantTimeEqual,
  CryptoDecryptFailed,
  CryptoKeyInvalid,
  CryptoOperationFailed,
  CryptoUnsupportedVersion,
  decryptToken,
  encryptToken,
  hmacSign,
  hmacVerify,
  randomToken,
  sha256Hex,
} from "./crypto";

/** A valid key of the shape `TOKEN_ENCRYPTION_KEY` has: 32 bytes, base64. */
const keyOf = (byte: number) =>
  btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)));

const key = keyOf(7);
const otherKey = keyOf(9);

afterEach(() => vi.restoreAllMocks());

const seal = (plaintext: string) => Effect.runPromise(encryptToken(key, plaintext));
const open = (token: string) => Effect.runPromise(decryptToken(key, token));
const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flip(effect));

const bytesOf = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
    character.charCodeAt(0),
  );

const base64UrlOf = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

describe("encryptToken / decryptToken", () => {
  it("round-trips a token", async () => {
    const plaintext = "refresh-token-01HQ8Z5V3K";
    expect(await open(await seal(plaintext))).toBe(plaintext);
  });

  it("round-trips unicode", async () => {
    const plaintext = "señal 🎧 東京";
    expect(await open(await seal(plaintext))).toBe(plaintext);
  });

  it("writes v1.<iv>.<ciphertext> with base64url parts", async () => {
    const token = await seal("token");
    const parts = token.split(".");

    expect(parts).toHaveLength(3);

    const [version, iv, ciphertext] = parts;
    expect(version).toBe("v1");
    expect(iv).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(ciphertext).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(iv).not.toContain("+");
    expect(iv).not.toContain("/");
    expect(iv).not.toContain("=");
    expect(bytesOf(iv ?? "")).toHaveLength(12);
  });

  it("uses a fresh IV for every value", async () => {
    const first = await seal("same");
    const second = await seal("same");

    expect(first).not.toBe(second);
    expect(first.split(".")[1]).not.toBe(second.split(".")[1]);
  });

  it("fails when a ciphertext byte is flipped", async () => {
    const [version, iv, ciphertext] = (await seal("token")).split(".");
    const bytes = bytesOf(ciphertext ?? "");
    bytes[0] = (bytes[0] ?? 0) ^ 0x01;
    const tampered = `${version}.${iv}.${base64UrlOf(bytes)}`;

    const failure = await failureOf(decryptToken(key, tampered));
    expect(failure).toBeInstanceOf(CryptoDecryptFailed);
  });

  it("fails when an IV byte is flipped", async () => {
    const [version, iv, ciphertext] = (await seal("token")).split(".");
    const bytes = bytesOf(iv ?? "");
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0x01;
    const tampered = `${version}.${base64UrlOf(bytes)}.${ciphertext}`;

    const failure = await failureOf(decryptToken(key, tampered));
    expect(failure).toBeInstanceOf(CryptoDecryptFailed);
  });

  it("rejects an unknown version with a declared error", async () => {
    const [, iv, ciphertext] = (await seal("token")).split(".");
    const failure = await failureOf(
      decryptToken(key, `v2.${iv}.${ciphertext}`),
    );

    expect(failure).toBeInstanceOf(CryptoUnsupportedVersion);
    expect(failure).toMatchObject({ _tag: "CryptoUnsupportedVersion", version: "v2" });
  });

  it("rejects a truncated or malformed value", async () => {
    for (const malformed of ["", "not-a-token", "v1.only-two", "v1..", "v1.a.b.c"]) {
      const failure = await failureOf(decryptToken(key, malformed));
      expect(failure).toBeInstanceOf(CryptoDecryptFailed);
    }
  });

  it("fails to decrypt with another key", async () => {
    // Both keys are valid 32-byte values, so this must fail authentication
    // rather than with a key-length complaint.
    const token = await seal("token");
    const failure = await failureOf(decryptToken(otherKey, token));

    expect(failure).toBeInstanceOf(CryptoDecryptFailed);
  });
});

describe("TOKEN_ENCRYPTION_KEY validation", () => {
  const invalidKeys = [
    "",
    "not base64!",
    btoa(String.fromCharCode(...new Uint8Array(16))),
    btoa(String.fromCharCode(...new Uint8Array(31))),
    btoa(String.fromCharCode(...new Uint8Array(33))),
  ];

  it("rejects a key of the wrong length before encrypting", async () => {
    for (const invalid of invalidKeys) {
      const failure = await failureOf(encryptToken(invalid, "token"));
      expect(failure).toBeInstanceOf(CryptoKeyInvalid);
    }
  });

  it("rejects a key of the wrong length before decrypting", async () => {
    const token = await seal("token");

    for (const invalid of invalidKeys) {
      const failure = await failureOf(decryptToken(invalid, token));
      expect(failure).toBeInstanceOf(CryptoKeyInvalid);
    }
  });

  it("accepts a base64 key copied with padding or url-safe characters", async () => {
    const standard = btoa(String.fromCharCode(...new Uint8Array(32).fill(251)));
    const urlSafe = standard
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");

    expect(standard).toContain("+");
    expect(standard).toContain("/");

    const sealed = await Effect.runPromise(encryptToken(urlSafe, "token"));
    expect(await Effect.runPromise(decryptToken(standard, sealed))).toBe("token");
  });
});

describe("sha256Hex", () => {
  it("matches the known SHA-256 vector", async () => {
    expect(await Effect.runPromise(sha256Hex("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes the empty string", async () => {
    expect(await Effect.runPromise(sha256Hex(""))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});

describe("randomToken", () => {
  it("returns unpadded base64url of the requested size", () => {
    const token = randomToken(32);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(16)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => randomToken(32)));
    expect(tokens.size).toBe(100);
  });
});

describe("hmacSign / hmacVerify", () => {
  it("matches the known HMAC-SHA-256 vector", async () => {
    expect(
      await Effect.runPromise(
        hmacSign("key", "The quick brown fox jumps over the lazy dog"),
      ),
    ).toBe("97yD9DBThCSxMpjmqm-xQ-9NWaFJRhdZl0edvC0aPNg");
  });

  it("verifies its own signature", async () => {
    const signature = await Effect.runPromise(hmacSign("secret", "a|b"));
    expect(await Effect.runPromise(hmacVerify("secret", "a|b", signature))).toBe(true);
  });

  it("rejects a changed payload", async () => {
    const signature = await Effect.runPromise(hmacSign("secret", "a|b"));
    expect(await Effect.runPromise(hmacVerify("secret", "a|c", signature))).toBe(false);
  });

  it("rejects another secret", async () => {
    const signature = await Effect.runPromise(hmacSign("secret", "a|b"));
    expect(await Effect.runPromise(hmacVerify("other", "a|b", signature))).toBe(false);
  });

  it("rejects a malformed signature", async () => {
    for (const bad of ["", "short", "not base64!"]) {
      expect(await Effect.runPromise(hmacVerify("secret", "a|b", bad))).toBe(false);
    }
  });
});

describe("constantTimeEqual", () => {
  it("accepts equal strings", () => {
    expect(constantTimeEqual("abcdef", "abcdef")).toBe(true);
    expect(constantTimeEqual("", "")).toBe(true);
  });

  it("rejects a single changed character", () => {
    expect(constantTimeEqual("abcdef", "abcdeg")).toBe(false);
    expect(constantTimeEqual("abcdef", "Abcdef")).toBe(false);
  });

  it("rejects different lengths", () => {
    expect(constantTimeEqual("abcdef", "abcde")).toBe(false);
    expect(constantTimeEqual("", "a")).toBe(false);
  });
});

describe("platform failures", () => {
  it("reports a digest rejection as a declared error", async () => {
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() =>
      Promise.reject(new Error("digest unavailable")),
    );

    const failure = await failureOf(sha256Hex("abc"));

    expect(failure).toBeInstanceOf(CryptoOperationFailed);
  });

  it("reports an encryption rejection as a declared error", async () => {
    vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(() =>
      Promise.reject(new Error("encrypt unavailable")),
    );

    const failure = await failureOf(encryptToken(key, "token"));

    expect(failure).toBeInstanceOf(CryptoOperationFailed);
  });

  it("reports an HMAC key import rejection as a key error", async () => {
    vi.spyOn(crypto.subtle, "importKey").mockImplementationOnce(() =>
      Promise.reject(new Error("import unavailable")),
    );

    const failure = await failureOf(hmacSign("secret", "payload"));

    expect(failure).toBeInstanceOf(CryptoKeyInvalid);
  });

  it("reports a signing rejection as a declared error", async () => {
    vi.spyOn(crypto.subtle, "sign").mockImplementationOnce(() =>
      Promise.reject(new Error("sign unavailable")),
    );

    const failure = await failureOf(hmacSign("secret", "payload"));

    expect(failure).toBeInstanceOf(CryptoOperationFailed);
  });
});
