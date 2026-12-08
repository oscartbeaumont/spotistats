import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * A library transfer: match items, pause for review, then write the target (T20).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class TransferWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
