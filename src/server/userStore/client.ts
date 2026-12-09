import { Context, Effect, Layer } from "effect";

import { CloudflareEnv } from "../env";
import type { UserStore } from "./UserStore";

/** Creates the RPC stub for one account's history store. */
export interface UserStoresShape {
  readonly forAccount: (accountId: string) => DurableObjectStub<UserStore>;
}

/**
 * The Effect service behind every history read and write.
 *
 * Workflows and handlers ask for an account, not a binding, so tests can
 * replace this with a stub object and nothing else has to know how Durable
 * Object ids are derived.
 */
export class UserStores extends Context.Service<UserStores, UserStoresShape>()(
  "spotistats/UserStores",
) {}

export const UserStoresLive: Layer.Layer<UserStores, never, CloudflareEnv> =
  Layer.effect(
    UserStores,
    Effect.map(CloudflareEnv, (env) => ({
      forAccount: (accountId: string) =>
        env.USER_STORE.get(env.USER_STORE.idFromName(accountId)),
    })),
  );
