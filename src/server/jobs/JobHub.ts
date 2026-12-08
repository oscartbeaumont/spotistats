import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * Live progress for one job, fanned out over hibernating WebSockets.
 *
 * T09 implements publish and the socket upgrade; T01 only declares the class
 * so the binding exists and the Worker boots.
 */
export class JobHub extends DurableObject<Env> {}
