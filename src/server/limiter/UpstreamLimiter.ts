import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * The token bucket and daily quota for one upstream music service.
 *
 * T08 implements acquire and report429; T01 only declares the class so the
 * binding exists and the Worker boots.
 */
export class UpstreamLimiter extends DurableObject<Env> {}
