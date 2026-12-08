import { Effect } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api } from "~/api";
import { MergeOfferRejected, type MergeJobParams } from "~/api/account";

import { withAccount } from "../api";
import { verifyMergeOffer } from "../auth/mergeOffer";
import { Accounts } from "../db/accounts";
import type { Env } from "../env";
import { toRecord } from "../jobs/api";
import { Jobs } from "../jobs/jobs";

/**
 * `POST /api/account/merge` (T22, ARCHITECTURE §5).
 *
 * The offer is the proof: T11 signed it when the browser showed it owned both
 * provider accounts, and it names the survivor (A) and the merged account (B).
 * This route only checks that proof against the session and starts the job;
 * the merge itself runs in `MergeAccountsWorkflow`.
 */

/** The CSRF origin check lives in the middleware, as it does for every route. */
export const MergeGroupLive = (
  env: Pick<Env, "TOKEN_ENCRYPTION_KEY">,
) =>
  HttpApiBuilder.group(Api, "account-merge", (handlers) =>
    handlers.handle("merge", ({ request, payload }) =>
      withAccount(request, ({ account }) =>
        Effect.gen(function* () {
          const offer = yield* verifyMergeOffer(
            env.TOKEN_ENCRYPTION_KEY,
            payload.offer,
            Date.now(),
          ).pipe(
            Effect.catchTags({
              MergeOfferInvalid: () =>
                Effect.fail(
                  new MergeOfferRejected({ reason: "invalid" }),
                ),
              MergeOfferExpired: () =>
                Effect.fail(
                  new MergeOfferRejected({ reason: "expired" }),
                ),
            }),
          );

          // The offer names the account it was issued for. A stale tab signed
          // in as somebody else must not redeem it.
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

          return toRecord(
            yield* jobs.create({
              accountId: account.id,
              kind: "merge",
              params,
            }),
          );
        }),
      ),
    ),
  );
