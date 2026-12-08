import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * One account's listening history, in its own SQLite database.
 *
 * T06 implements ingest, dedupe and the stats queries; T01 only declares the
 * class so the binding exists and the Worker boots. Until then it answers
 * nothing and stores nothing.
 */
export class UserStore extends DurableObject<Env> {}
