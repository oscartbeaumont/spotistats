import { Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { UpstreamError } from "./errors";
import { JobRecord, TooManyActiveJobsConflict } from "./jobs";
import { ServiceId } from "./services";

/**
 * Merging two accounts (T22, ARCHITECTURE §5).
 *
 * A link callback that finds an identity on another account redirects with a
 * signed, ten-minute offer (T11). The signed-in account A redeems it here; the
 * offer names A and B, so the server never trusts the redirect alone. The merge
 * itself is a job because copying one account's history into another can take
 * longer than a request, and the same JobHub progress every other job uses
 * shows how far it has got.
 */

/** The body of `POST /api/account/merge`: the offer T11 put in the URL. */
export const MergeRequest = Schema.Struct({
  // Bounded before verification: a huge string is a bad request, not an offer.
  offer: Schema.String.check(Schema.isMaxLength(4096)),
});

export type MergeRequest = typeof MergeRequest.Type;

/**
 * The offer did not survive verification.
 *
 * `expired` and `invalid` are separate so the merge screen can tell someone to
 * start the link again rather than report a corrupted link. `same-account` is
 * a genuine but pointless offer, refused before it can queue a job.
 */
export class MergeOfferRejected extends Schema.TaggedError<
  MergeOfferRejected,
  { readonly brand: unique symbol }
>()("MergeOfferRejected", {
  reason: Schema.Literals(["invalid", "expired", "same-account"]),
}) {}

/** The params the merge job stores, validated again by the workflow. */
export const MergeJobParams = Schema.Struct({
  /** The signed-in account, which survives the merge. */
  survivorAccountId: Schema.String,
  /** The account being merged in and then deleted. */
  mergedAccountId: Schema.String,
});

export type MergeJobParams = typeof MergeJobParams.Type;

/**
 * One account's side of the merge confirmation (T28).
 *
 * It carries only what the screen shows: who the account is, the services it
 * has connected, and how much history is at stake. No tokens, emails or
 * external ids, because the offer holder is signed in as the survivor and the
 * merged account may not be theirs yet.
 */
export const MergeAccountSummary = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  username: Schema.NullOr(Schema.String),
  createdAt: Schema.Finite,
  plays: Schema.Finite,
  tracks: Schema.Finite,
  services: Schema.Array(ServiceId),
});

export type MergeAccountSummary = typeof MergeAccountSummary.Type;

/** Both sides of a merge, in the order the screen reads them. */
export const MergePreview = Schema.Struct({
  survivor: MergeAccountSummary,
  merged: MergeAccountSummary,
});

export type MergePreview = typeof MergePreview.Type;

const mergeErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  HttpApiSchema.status(400)(MergeOfferRejected),
  TooManyActiveJobsConflict,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

/** `POST /api/account/merge`: start a merge job for the signed-in account. */
export const MergeGroup = HttpApiGroup.make("account-merge").add(
  HttpApiEndpoint.get("preview", "/api/account/merge", {
    // The offer is the whole proof; it travels in the URL so opening the page
    // is a read. It is verified before either account is named.
    query: {
      offer: Schema.String.check(Schema.isMaxLength(4096)),
    },
    success: MergePreview,
    error: mergeErrors,
  }),
  HttpApiEndpoint.post("merge", "/api/account/merge", {
    payload: MergeRequest,
    success: JobRecord,
    error: mergeErrors,
  }),
);
