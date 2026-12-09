import type { Env } from "../env";
import { TransferGroupLive } from "./transfers";

/**
 * The transfers group for API tests that predate T20.
 *
 * `HttpApiBuilder.layer(Api)` requires a handler layer for every group, and
 * the existing route tests only exercise other groups. This supplies the real
 * handler with a placeholder binding: constructing it reads no binding, and
 * the routes are never called.
 */
// oxlint-disable-next-line quality/no-chained-type-assertions -- tests never call the transfer routes
export const TransferGroupTestLive = TransferGroupLive({} as unknown as Env);
