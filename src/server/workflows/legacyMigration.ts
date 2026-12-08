import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * The one-off cutover coordinator that starts one MigrateUserWorkflow per legacy account (T37).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class LegacyMigrationWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
