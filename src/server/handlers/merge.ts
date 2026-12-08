import { Effect, Option, Schema } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api, ServiceId, UpstreamError } from "~/api";
import {
  MergeJobParams,
  MergeOfferRejected,
  type MergePreview,
} from "~/api/account";
import { isTerminal } from "~/lib/jobs";

import { withAccount } from "../api";
import { verifyMergeOffer } from "../auth/mergeOffer";
import { Accounts, type Account } from "../db/accounts";
import { Identities } from "../db/identities";
import { Profiles } from "../db/profiles";
import type { Env } from "../env";
import { toRecord } from "../jobs/api";
import { Jobs } from "../jobs/jobs";
import { UserStores } from "../userStore/client";

/**
 * `GET|POST /api/account/merge` (T22, ARCHITECTURE §5).
 *
 * The offer is the proof: T11 signed it when the browser showed it owned both
 * provider accounts, and it names the survivor (A) and the merged account (B).
 * The GET previews both accounts for the confirmation screen (T28); the POST
 * checks the same proof against the session and starts `MergeAccountsWorkflow`.
 */

/** An internal wrapper so the RPC's cause stays typed until it is logged. */
class UserStoreReadFailed extends Schema.TaggedError<
  UserStoreReadFailed,
  { readonly brand: unique symbol }
>()("UserStoreReadFailed", {
  message: Schema.String,
  cause: Schema.String,
}) {}

/**
 * A UserStore RPC failure becomes the declared 502 the screen can explain.
 *
 * The cause goes to the Worker log, not to the response: a Durable Object
 * rejection can carry internal ids or SQL text, and the merge screen only
 * needs to say that the history could not be counted.
 */
const read = <A>(
  run: () => PromiseLike<A>,
  message: string,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new UserStoreReadFailed({ message, cause: String(cause) }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(error.message + ": " + error.cause),
    ),
    Effect.mapError(
      (error) =>
        new UpstreamError({
          service: "user-store",
          status: null,
          message: error.message,
        }),
    ),
  );

/** The offer did not verify; each reason is the client's own message. */
const rejectOffer = (secret: string, token: string) =>
  verifyMergeOffer(secret, token, Date.now()).pipe(
    Effect.catchTags({
      MergeOfferInvalid: () =>
        Effect.fail(new MergeOfferRejected({ reason: "invalid" })),
      MergeOfferExpired: () =>
        Effect.fail(new MergeOfferRejected({ reason: "expired" })),
    }),
  );

/**
 * Whether an existing merge job is for the same pair of accounts.
 *
 * The saved `params_json` is decoded through the same schema the job was
 * created with, so a row from an older build reads as "not the same" rather
 * than being matched by string comparison.
 */
const sameMerge = (paramsJson: string, params: MergeJobParams): boolean => {
  try {
    const decoded = Option.getOrNull(
      Schema.decodeUnknownOption(MergeJobParams)(JSON.parse(paramsJson)),
    );

    return (
      decoded !== null &&
      decoded.survivorAccountId === params.survivorAccountId &&
      decoded.mergedAccountId === params.mergedAccountId
    );
  } catch {
    return false;
  }
};

/**
 * A job id derived from the offer's signature.
 *
 * The same offer posted twice produces the same id, so the second insert loses
 * the primary-key race and the jobs service hands back the job the first one
 * created. The offer is already unique per redemption window.
 */
const mergeJobId = (offer: string): Effect.Effect<string, UpstreamError> =>
  Effect.tryPromise({
    try: async () => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(offer),
      );
      const hex = [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

      return `merge-${hex.slice(0, 32)}`;
    },
    catch: (cause) => {
      console.error("Could not derive the merge job id", cause);

      return new UpstreamError({
        service: "database",
        message: "Could not prepare the merge job",
        status: null,
      });
    },
  });

/** The canonical service order, so two cards list their chips the same way. */
const serviceRank = new Map<string, number>(
  ServiceId.literals.map((service, index) => [service, index]),
);

/**
 * What the merge screen may know about one account.
 *
 * It deliberately reads only public-safe columns: the display name, username
 * and avatars the person already sees, the connection names, and the history
 * counts from the UserStore. Tokens, emails and cursors never leave the
 * Worker (ARCHITECTURE §10).
 */
const summaryOf = (account: Account): Effect.Effect<
  MergePreview["survivor"],
  UpstreamError,
  Accounts | Identities | Profiles | UserStores
> =>
  Effect.gen(function* () {
    const identities = yield* Identities;
    const profiles = yield* Profiles;
    const stores = yield* UserStores;

    const linked = yield* identities.listByAccount(account.id);
    const profile = yield* profiles.byAccount(account.id);
    const counts = yield* read(
      () => stores.forAccount(account.id).counts(),
      "Failed to count the account's history",
    );

    const services = [...new Set(linked.map((identity) => identity.service))]
      .filter((service): service is ServiceId => serviceRank.has(service))
      .sort(
        (left, right) =>
          (serviceRank.get(left) ?? 0) - (serviceRank.get(right) ?? 0),
      );

    return {
      id: account.id,
      displayName: account.displayName,
      avatarUrl: account.avatarUrl,
      username: profile?.username ?? null,
      createdAt: account.createdAt,
      plays: counts.canonicalPlays,
      tracks: counts.tracks,
      services,
    };
  });

/** The CSRF origin check lives in the middleware, as it does for every route. */
export const MergeGroupLive = (env: Pick<Env, "TOKEN_ENCRYPTION_KEY">) =>
  HttpApiBuilder.group(Api, "account-merge", (handlers) =>
    handlers
      .handle("preview", ({ request, query }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const offer = yield* rejectOffer(
              env.TOKEN_ENCRYPTION_KEY,
              query.offer,
            );

            // The offer names the account it was issued for. A stale tab
            // signed in as somebody else must not learn about the other one.
            if (offer.survivorAccountId !== account.id) {
              return yield* new HttpApiError.Forbidden({});
            }

            if (offer.mergedAccountId === account.id) {
              return yield* new MergeOfferRejected({ reason: "same-account" });
            }

            const accounts = yield* Accounts;
            const merged = yield* accounts.byId(offer.mergedAccountId);

            if (merged === null) {
              return yield* new HttpApiError.NotFound({});
            }

            return {
              survivor: yield* summaryOf(account),
              merged: yield* summaryOf(merged),
            };
          }),
        ),
      )
      .handle("merge", ({ request, payload }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const offer = yield* rejectOffer(
              env.TOKEN_ENCRYPTION_KEY,
              payload.offer,
            );

            // The offer names the account it was issued for. A stale tab
            // signed in as somebody else must not redeem it.
            if (offer.survivorAccountId !== account.id) {
              return yield* new HttpApiError.Forbidden({});
            }

            if (offer.mergedAccountId === account.id) {
              return yield* new MergeOfferRejected({ reason: "same-account" });
            }

            const accounts = yield* Accounts;

            if ((yield* accounts.byId(offer.mergedAccountId)) === null) {
              return yield* new HttpApiError.NotFound({});
            }

            const params: MergeJobParams = {
              survivorAccountId: account.id,
              mergedAccountId: offer.mergedAccountId,
            };
            const jobs = yield* Jobs;

            // A double submit (or a retried request) must not start a second
            // merge: two workflows would move the same history twice.
            const existing = (yield* jobs.list(account.id, 100)).find(
              (job) =>
                job.kind === "merge" &&
                !isTerminal(job.status) &&
                sameMerge(job.paramsJson, params),
            );

            if (existing !== undefined) return toRecord(existing);

            return toRecord(
              yield* jobs.create({
                accountId: account.id,
                kind: "merge",
                params,
                id: yield* mergeJobId(payload.offer),
              }),
            );
          }),
        ),
      ),
  );
