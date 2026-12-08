import { WorkflowEntrypoint } from "cloudflare:workers";

import type { Env } from "../env";

/**
 * Server-side history imports: Last.fm backfill and archive restores (T14, T18).
 *
 * T01 declares the class so the binding and `cf dev` are complete; the run
 * logic lands with the task that owns it.
 */
export class HistoryImportWorkflow extends WorkflowEntrypoint<Env> {
  run(): Promise<void> {
    return Promise.resolve();
  }
}
