import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * A library backup streamed into R2, downloadable for 24 hours (T21).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class BackupWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
