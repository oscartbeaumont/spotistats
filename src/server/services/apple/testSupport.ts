import { Effect } from "effect";

import type { AcquireRequest, AcquireResult } from "../../limiter/bucket";
import type {
  LimiterNamespace,
  LimiterStub,
  UpstreamOptions,
} from "../../limiter/client";
import type { ReportReply } from "../../limiter/protocol";

/**
 * Test-only helpers for the Apple service.
 *
 * A real MusicKit key is never in the repository, so every suite generates one
 * per run. The limiter double always grants, which keeps a test about Apple's
 * JSON focused on Apple rather than on T08's bucket.
 */

export interface AppleTestKey {
  readonly privateKeyPem: string;
  readonly publicKey: CryptoKey;
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary);
};

/** A fresh P-256 key in the `.p8` shape Apple hands out. */
export const generateAppleKeyPair = async (): Promise<AppleTestKey> => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const lines = toBase64(pkcs8).match(/.{1,64}/g)?.join("\n") ?? "";

  return {
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`,
    publicKey: pair.publicKey,
  };
};

export const limiterStub = (overrides: Partial<LimiterStub> = {}): LimiterStub => ({
  acquire: async (_request: AcquireRequest): Promise<AcquireResult> => ({
    kind: "granted",
    grantedAtMs: 0,
  }),
  report429: async (): Promise<ReportReply> => ({ kind: "reported" }),
  ...overrides,
});

const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other: DurableObjectId) => other.toString() === name,
});

export const limiterNamespace = (stub: LimiterStub): LimiterNamespace => ({
  idFromName: idOf,
  get: () => stub,
});

/** The limiter retries once with no sleeping, so a 429 test stays instant. */
export const noWaiting: UpstreamOptions = {
  maxAttempts: 1,
  sleep: () => Effect.void,
  random: () => 0,
  baseDelayMs: 500,
};

/** Decodes an unpadded base64url string into bytes. */
export const base64UrlBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);

  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};
