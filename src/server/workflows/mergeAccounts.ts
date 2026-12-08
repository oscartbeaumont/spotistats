import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * Merge two accounts once the user proves ownership of both (T22).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class MergeAccountsWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
