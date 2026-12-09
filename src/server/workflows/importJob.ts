import { Option, Schema } from "effect";

import { ImportKind, LastfmBackfillJob } from "~/api/imports";

/**
 * Which importer owns a `HISTORY_IMPORT` job (ARCHITECTURE §7.4).
 *
 * Both the server-side Last.fm backfill and T18's browser-driven file imports
 * create `kind: "import"` jobs, so the workflow cannot assume every payload is
 * its own. A file import is driven by `POST /api/imports/:jobId/batches` and
 * `/complete`, so the workflow must leave it alone; only a payload it does not
 * recognise is worth reporting as unsupported.
 */

export type ImportJob =
  | { readonly kind: "lastfm-backfill"; readonly job: LastfmBackfillJob }
  /** A file import: the browser posts its batches and completion over HTTP. */
  | { readonly kind: "client-driven" }
  /** A payload this build cannot run, such as a job from a newer deployment. */
  | { readonly kind: "unknown" };

const fileImportKinds: ReadonlySet<string> = new Set(ImportKind.literals);

const payloadKind = (payload: unknown): string | null => {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("kind" in payload)) return null;

  const kind: unknown = payload.kind;

  return typeof kind === "string" ? kind : null;
};

export const classifyImportJob = (payload: unknown): ImportJob => {
  const lastfm = Schema.decodeUnknownOption(LastfmBackfillJob)(payload);

  if (Option.isSome(lastfm)) {
    return { kind: "lastfm-backfill", job: lastfm.value };
  }

  const kind = payloadKind(payload);

  if (kind !== null && fileImportKinds.has(kind)) {
    return { kind: "client-driven" };
  }

  return { kind: "unknown" };
};

/** What the dispatch does; injected so the decision is testable without the platform. */
export interface ImportJobHooks {
  readonly runLastfm: (job: LastfmBackfillJob) => Promise<void>;
  readonly fail: (error: string) => Promise<void>;
}

/**
 * Dispatches one history-import payload.
 *
 * A file import returns without touching the job: its status and progress come
 * from the batched HTTP endpoints, so publishing `failed` here would fail every
 * upload the moment it starts.
 */
export const runImportJob = async (
  payload: unknown,
  hooks: ImportJobHooks,
): Promise<void> => {
  const dispatch = classifyImportJob(payload);

  switch (dispatch.kind) {
    case "client-driven":
      return;
    case "unknown":
      await hooks.fail("This import job is not one this build can run.");
      return;
    case "lastfm-backfill":
      await hooks.runLastfm(dispatch.job);
  }
};
