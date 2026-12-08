import { api } from "~/client/api";
import { downloadTextFile } from "~/lib/download";
import { exportFilename } from "~/lib/library";

/**
 * The Library's raw call (T31).
 *
 * Everything else the page needs is a declared `HttpApi` endpoint. A plays
 * export is different: it is handed straight to the browser as a file
 * download rather than read into the page. Archive uploads live in
 * `client/transfer.ts`, next to the transfer wizard that also uses them, so
 * there is one implementation rather than two that drift.
 */

/**
 * Downloads every canonical play as a file.
 *
 * The export comes from the account's UserStore (T07), so it is the merged
 * history across every source, not the old Spotify-shaped table. The file is
 * named for the day it was made, so two exports never overwrite each other.
 */
export async function downloadPlays(
  kind: "json" | "csv",
  now = Date.now(),
): Promise<void> {
  if (kind === "json") {
    const history = await api.exportJson();

    downloadTextFile(
      exportFilename("json", now),
      JSON.stringify(history, null, 2),
      "application/json; charset=utf-8",
    );

    return;
  }

  const csv = await api.exportCsv();

  downloadTextFile(
    exportFilename("csv", now),
    csv,
    "text/csv; charset=utf-8",
  );
}
