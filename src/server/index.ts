import { env } from "cloudflare:workers";

import { handleRequest } from "virtual:solid-ssr-handler";

import { MaintenanceLive } from "./handler";
import { createWorker } from "./worker";

/**
 * The Cloudflare Worker entry.
 *
 * Start mode owns the page render through `virtual:solid-ssr-handler`, which
 * also runs `start.middleware` (the JSON API and the stats OAuth routes). The
 * worker adds the queue consumer and the cron triggers. The handlers
 * themselves live in `worker.ts` so they can be tested without these platform
 * modules.
 *
 * The named exports are the classes `cloudflare.config.ts` provisions: Durable
 * Objects and Workflows only exist on the platform if the entry module exports
 * them, so they are re-exported here even while their bodies are stubs.
 */
export default createWorker({
  services: MaintenanceLive,
  handleRequest,
  maintenanceMode: () => env.MAINTENANCE_MODE,
});

export { JobHub } from "./jobs/JobHub";
export { UpstreamLimiter } from "./limiter/UpstreamLimiter";
export { UserStore } from "./userStore/UserStore";
export { BackupWorkflow } from "./workflows/backup";
export { HistoryImportWorkflow } from "./workflows/historyImport";
export { LegacyMigrationWorkflow } from "./workflows/legacyMigration";
export { MergeAccountsWorkflow } from "./workflows/MergeAccountsWorkflow";
export { MigrateUserWorkflow } from "./workflows/migrateUser";
export { TransferWorkflow } from "./workflows/transfer";
