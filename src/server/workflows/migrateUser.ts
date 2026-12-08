import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * One legacy account's history, moved into its UserStore (T37).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class MigrateUserWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
