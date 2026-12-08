import { Option, Schema } from "effect";

import { UploadResult } from "~/api/backups";
import { api, apiFailureMessage } from "~/client/api";
import { downloadTextFile } from "~/lib/download";
import { exportFilename } from "~/lib/library";

/**
 * The Library's two raw calls (T31).
 *
 * Everything else the page needs is a declared `HttpApi` endpoint. These two
 * are different: an archive upload is `multipart/form-data`, which the
 * contract cannot carry, and a plays export is handed straight to the browser
 * as a file download.
 */

export type UploadOutcome =
  | { readonly ok: true; readonly upload: UploadResult }
  | { readonly ok: false; readonly message: string };

/** The message the worker sends with an upload refusal, when there is one. */
const refusalMessage = async (response: Response): Promise<string> => {
  try {
    const body: unknown = await response.json();

    if (typeof body === "object" && body !== null) {
      const record = body as { readonly message?: unknown; readonly reason?: unknown };

      if (typeof record.reason === "string" && record.reason !== "") {
        return record.reason;
      }

      if (typeof record.message === "string" && record.message !== "") {
        return record.message;
      }
    }
  } catch {
    // A non-JSON refusal still gets a useful sentence from the status below.
  }

  if (response.status === 413) {
    return "That archive is larger than 100 MB.";
  }

  if (response.status === 401) return "Your session expired. Sign in again.";

  return "That file could not be uploaded. Try again.";
};

/**
 * Uploads an archive file for a restore.
 *
 * The browser sends the file as it is (the worker accepts gzipped or plain
 * JSON) and the answer carries the archive's counts and source, which is what
 * the restore step shows before a target is picked.
 */
export async function uploadArchive(
  file: File,
  signal?: AbortSignal,
): Promise<UploadOutcome> {
  const body = new FormData();

  body.append("file", file, file.name);

  let response: Response;

  try {
    response = await fetch("/api/uploads", {
      method: "POST",
      body,
      signal,
    });
  } catch (error) {
    return { ok: false, message: apiFailureMessage(error) };
  }

  if (!response.ok) {
    return { ok: false, message: await refusalMessage(response) };
  }

  let value: unknown;

  try {
    value = await response.json();
  } catch {
    return { ok: false, message: "The upload answer could not be read. Try again." };
  }

  const decoded = Option.getOrNull(
    Schema.decodeUnknownOption(UploadResult)(value),
  );

  if (decoded === null) {
    return { ok: false, message: "The upload answer could not be read. Try again." };
  }

  return { ok: true, upload: decoded };
}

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
