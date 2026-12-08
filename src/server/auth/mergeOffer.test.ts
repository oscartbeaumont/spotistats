import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { encodeBase64Url, hmacSign } from "../crypto";
import {
  MergeOfferExpired,
  MergeOfferInvalid,
  createMergeOffer,
  mergeOfferLifetimeMs,
  verifyMergeOffer,
} from "./mergeOffer";

const secret = "merge-offer-test-secret";
const now = 1_700_000_000_000;

afterEach(() => vi.restoreAllMocks());

const create = (survivorAccountId = "account-a", mergedAccountId = "account-b") =>
  Effect.runPromise(
    createMergeOffer(secret, { survivorAccountId, mergedAccountId }, now),
  );

const verify = (token: string, at = now) =>
  Effect.runPromise(verifyMergeOffer(secret, token, at));

const verifyFailure = (token: string, at = now) =>
  Effect.runPromise(Effect.flip(verifyMergeOffer(secret, token, at)));

describe("merge offers", () => {
  it("signs both accounts and a ten-minute window", async () => {
    const token = await create();
    const offer = await verify(token);

    expect(offer).toEqual({
      survivorAccountId: "account-a",
      mergedAccountId: "account-b",
      issuedAt: now,
      expiresAt: now + mergeOfferLifetimeMs,
    });
    expect(mergeOfferLifetimeMs).toBe(600_000);
  });

  it("rejects a token signed with another secret", async () => {
    const token = await create();
    const failure = await Effect.runPromise(
      Effect.flip(verifyMergeOffer(`other-${secret}`, token, now)),
    );

    expect(failure).toBeInstanceOf(MergeOfferInvalid);
  });

  it("rejects a tampered payload", async () => {
    const token = await create();
    const [, signature = ""] = token.split(".");
    const forgedPayload = encodeBase64Url(
      JSON.stringify({
        v: 1,
        a: "attacker-account",
        b: "account-b",
        iat: now,
        exp: now + mergeOfferLifetimeMs,
      }),
    );

    expect(await verifyFailure(`${forgedPayload}.${signature}`)).toBeInstanceOf(
      MergeOfferInvalid,
    );
  });

  it("rejects malformed tokens", async () => {
    for (const token of ["", "only-one-part", "a.b.c", ".", "payload."]) {
      expect(await verifyFailure(token), token).toBeInstanceOf(
        MergeOfferInvalid,
      );
    }
  });

  it("rejects an unknown payload version even with a valid signature", async () => {
    // A future offer must not be read by this build as a current one.
    const payload = encodeBase64Url(
      JSON.stringify({
        v: 2,
        a: "account-a",
        b: "account-b",
        iat: now,
        exp: now + mergeOfferLifetimeMs,
      }),
    );
    const signature = await Effect.runPromise(
      hmacSign(`spotistats/merge-offer/v1:${secret}`, payload),
    );

    expect(await verifyFailure(`${payload}.${signature}`)).toBeInstanceOf(
      MergeOfferInvalid,
    );
  });

  it("reports an expired but genuine offer separately", async () => {
    const token = await create();
    const failure = await verifyFailure(token, now + mergeOfferLifetimeMs);

    expect(failure).toBeInstanceOf(MergeOfferExpired);

    if (failure instanceof MergeOfferExpired) {
      expect(failure.expiresAt).toBe(now + mergeOfferLifetimeMs);
    }
  });

  it("still verifies one millisecond before expiry", async () => {
    const token = await create();

    await expect(
      verify(token, now + mergeOfferLifetimeMs - 1),
    ).resolves.toMatchObject({ survivorAccountId: "account-a" });
  });

  it("absorbs a signing platform failure into an invalid offer", async () => {
    vi.spyOn(crypto.subtle, "sign").mockImplementationOnce(() =>
      Promise.reject(new Error("sign unavailable")),
    );

    const failure = await verifyFailure("payload.signature");

    expect(failure).toBeInstanceOf(MergeOfferInvalid);
  });
});
