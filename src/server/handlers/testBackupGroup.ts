import type { Env } from "../env";
import { BackupGroupLive } from "./backups";

/**
 * The backups group for API tests that predate T21.
 *
 * `HttpApiBuilder.layer(Api)` requires a handler layer for every group, and
 * the existing route tests only exercise other groups. This supplies the real
 * handler with a placeholder binding: constructing it reads no binding, and
 * the routes are never called.
 */
// oxlint-disable-next-line quality/no-chained-type-assertions -- tests never call the backup routes
export const BackupGroupTestLive = BackupGroupLive({} as unknown as Env);
