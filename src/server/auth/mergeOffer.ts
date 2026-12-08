import { Effect, Schema } from "effect";

import {
  decodeBase64Url,
  encodeBase64Url,
  hmacSign,
  hmacVerify,
  type CryptoKeyInvalid,
  type CryptoOperationFailed,
} from "../crypto";

/**
 * A merge offer: proof that the browser that proved ownership of one provider
 * account may merge it into the account it is signed in as (T22).
 *
 * The offer is signed, not stored. A link callback that finds the identity on
 * another account redirects with one of these; the merge screen posts it back
 * and T22 verifies it before moving anything. Ten minutes is the same window
 * as the OAuth state, so a tab left open cannot merge accounts days later.
 */

/** How long an offer may be redeemed. */
export const mergeOfferLifetimeMs = 10 * 60 * 1000;

const offerVersion = 1;

/** The offer could not be read: malformed, tampered with or signed elsewhere. */
export class MergeOfferInvalid extends Schema.TaggedError<
  MergeOfferInvalid,
  { readonly brand: unique symbol }
>()("MergeOfferInvalid", {
  message: Schema.String,
}) {}

/** The offer is genuine but its ten minutes have passed. */
export class MergeOfferExpired extends Schema.TaggedError<
  MergeOfferExpired,
  { readonly brand: unique symbol }
>()("MergeOfferExpired", {
  expiresAt: Schema.Finite,
}) {}

export interface CreateMergeOfferInput {
  /** The signed-in account A, which survives the merge. */
  readonly survivorAccountId: string;
  /** The account B that owns the identity being linked. */
  readonly mergedAccountId: string;
}

export interface MergeOffer {
  readonly survivorAccountId: string;
  readonly mergedAccountId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/**
 * Domain separation from the other HMAC uses of `TOKEN_ENCRYPTION_KEY`
 * (T04). The key material is the same, but a merge offer can never verify as
 * anything else, and vice versa.
 */
const offerKey = (secret: string): string =>
  `spotistats/merge-offer/v1:${secret}`;

interface OfferPayload {
  readonly v: 1;
  readonly a: string;
  readonly b: string;
  readonly iat: number;
  readonly exp: number;
}

const invalid = (message: string) =>
  new MergeOfferInvalid({ message });

const parseOffer = (value: string): MergeOffer | null => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;

  const payload = parsed as Partial<OfferPayload>;

  if (payload.v !== offerVersion) return null;
  if (typeof payload.a !== "string" || payload.a.length === 0) return null;
  if (typeof payload.b !== "string" || payload.b.length === 0) return null;
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
    return null;
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return null;
  }

  return {
    survivorAccountId: payload.a,
    mergedAccountId: payload.b,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
};

/**
 * Signs an offer for A to merge B in.
 *
 * The payload names both accounts, so the receiver can check that the account
 * it is signed in as is A and not trust the redirect alone.
 */
export const createMergeOffer = (
  secret: string,
  input: CreateMergeOfferInput,
  now: number,
): Effect.Effect<string, CryptoKeyInvalid | CryptoOperationFailed> =>
  Effect.gen(function* () {
    const payload: OfferPayload = {
      v: offerVersion,
      a: input.survivorAccountId,
      b: input.mergedAccountId,
      iat: now,
      exp: now + mergeOfferLifetimeMs,
    };
    const encoded = encodeBase64Url(JSON.stringify(payload));
    const signature = yield* hmacSign(offerKey(secret), encoded);

    return `${encoded}.${signature}`;
  });

/**
 * Checks an offer's signature and expiry.
 *
 * The expiry is checked after the signature: an attacker cannot use an old but
 * genuine offer, and a forged one never reaches the expiry message.
 */
export const verifyMergeOffer = (
  secret: string,
  token: string,
  now: number,
): Effect.Effect<MergeOffer, MergeOfferInvalid | MergeOfferExpired> =>
  Effect.gen(function* () {
    const parts = token.split(".");

    if (parts.length !== 2) {
      return yield* invalid("The merge offer is not in payload.signature form.");
    }

    const [encoded = "", signature = ""] = parts;

    // A signing failure is this offer's failure, not a separate one the
    // screen has to explain: the browser only needs to start the merge again.
    // The crypto cause is logged so a broken secret is still traceable.
    const verified = yield* hmacVerify(offerKey(secret), encoded, signature).pipe(
      Effect.tapError((error) =>
        Effect.logWarning(
          `Could not verify the merge offer: ${error.message}`,
        ),
      ),
      Effect.catchTags({
        CryptoKeyInvalid: () =>
          Effect.fail(invalid("The merge offer could not be verified.")),
        CryptoOperationFailed: () =>
          Effect.fail(invalid("The merge offer could not be verified.")),
      }),
    );

    if (!verified) {
      return yield* invalid("The merge offer signature did not verify.");
    }

    const decoded = decodeBase64Url(encoded);

    if (decoded === null) {
      return yield* invalid("The merge offer payload is not base64url.");
    }

    const offer = parseOffer(decoded);

    if (offer === null) {
      return yield* invalid("The merge offer payload is not a known version.");
    }

    if (offer.expiresAt <= now) {
      return yield* new MergeOfferExpired({ expiresAt: offer.expiresAt });
    }

    return offer;
  });
