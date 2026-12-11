import { Effect, Schema } from "effect";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import { HttpApiClient } from "effect/http-api";

import { Api, type ServiceId } from "~/api";
import { maxRestoreArchiveBytes } from "~/api/archive";
import { UploadResult } from "~/api/backups";
import { TooManyActiveJobs, type JobItemStatus } from "~/api/jobs";
import {
  ServiceNotSupported,
  ServiceScopeMissing,
  TransferInvalid,
  type ReviewSubmission,
  type TransferParams,
} from "~/api/transfers";
import { apiFailureMessage, runApi } from "./api";

/**
 * The transfer and job endpoints, plus the two actions that are not routes.
 *
 * The calls live here rather than in `api.ts` so the wizard and the job page
 * share one surface with their own modules; an archive upload is
 * `multipart/form-data` because the browser has the file and a JSON body would
 * double its size, and the job's CSV report is a plain download. Both answer
 * with their own bytes, so neither fits `HttpApi`.
 */

const baseUrl =
  globalThis.location !== undefined
    ? globalThis.location.origin
    : "http://localhost";

const client = Effect.runSync(
  HttpApiClient.make(Api, { baseUrl }).pipe(
    Effect.provide(fetchHttpClientLayer),
  ),
);

/** Every call goes through `runApi`, so retry and the 401 sign-out are shared. */
export const transferApi = {
  /** The source library: playlists and the three category counts. */
  sources: (service: ServiceId) =>
    runApi(client.transfers.sources({ query: { service } })),

  create: (payload: TransferParams) =>
    runApi(client.transfers.create({ payload }), { retry: "none" }),

  catalogSearch: (service: ServiceId, q: string) =>
    runApi(client.transfers.catalogSearch({ query: { service, q } })),

  review: (id: string, payload: ReviewSubmission) =>
    runApi(client.transfers.review({ params: { id }, payload })),

  /** Recent jobs, newest first: the Library badge and the 409 links read it. */
  jobs: (limit = 20) => runApi(client.jobs.list({ query: { limit } })),

  job: (id: string) => runApi(client.jobs.get({ params: { id } })),

  items: (
    id: string,
    query: {
      status?: JobItemStatus;
      cursor?: number;
      limit?: number;
      order?: "asc" | "desc";
    } = {},
  ) => runApi(client.jobs.items({ params: { id }, query })),

  cancel: (id: string) => runApi(client.jobs.cancel({ params: { id } })),

  /** Clears the Library badge for this job; the job page does it on arrival. */
  markSeen: (id: string) => runApi(client.jobs.seen({ params: { id } })),
} as const;

export const uploadsPath = "/api/uploads";

/** The cap, in megabytes, for the sentence the page shows. */
const maxUploadMegabytes = Math.round(maxRestoreArchiveBytes / (1024 * 1024));

export const jobReportPath = (jobId: string): string =>
  `/api/jobs/${encodeURIComponent(jobId)}/report`;

/** The download's file name, so a retry report does not overwrite the first. */
export function reportFileName(jobId: string): string {
  return `spotistats-transfer-${jobId.slice(-4).toLowerCase()}.csv`;
}

export type UploadOutcome =
  | { readonly ok: true; readonly upload: UploadResult }
  | { readonly ok: false; readonly message: string };

/**
 * The page's wording for a refused upload.
 *
 * The archive routes answer with `{ _tag, message | reason }` rather than the
 * `HttpApi` error encoding, so the body is read for the sentence the server
 * already wrote and only the status is a fallback.
 */
export function uploadFailureMessage(status: number, body: unknown): string {
  const message =
    typeof body === "object" && body !== null && "message" in body
      ? (body as { readonly message?: unknown }).message
      : null;

  if (typeof message === "string" && message.trim() !== "") return message;

  const reason =
    typeof body === "object" && body !== null && "reason" in body
      ? (body as { readonly reason?: unknown }).reason
      : null;

  if (typeof reason === "string" && reason.trim() !== "") {
    return `That archive can't be restored: ${reason}`;
  }

  if (status === 413) {
    return `That file is larger than the ${maxUploadMegabytes} MB limit.`;
  }
  if (status === 401) return "Your session expired. Sign in again.";
  if (status === 400)
    return "Send the backup as a .zip, .json or .json.gz file.";

  return "We couldn't read that file. Try the backup again.";
}

const decodeUpload = Schema.decodeUnknownOption(UploadResult);

/**
 * Uploads a backup archive and waits for the server's verdict.
 *
 * It reports rather than throws: the wizard renders the reason beside the file
 * input and keeps every other choice, so a wrong file costs one pick.
 */
export async function uploadArchive(
  file: File,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadOutcome> {
  if (file.size > maxRestoreArchiveBytes) {
    return {
      ok: false,
      message: `That file is larger than the ${maxUploadMegabytes} MB limit.`,
    };
  }

  const form = new FormData();
  form.append("file", file);

  try {
    const response = await fetchImpl(uploadsPath, {
      method: "POST",
      body: form,
    });
    const body: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return { ok: false, message: uploadFailureMessage(response.status, body) };
    }

    const upload = decodeUpload(body);

    return upload._tag === "Some"
      ? { ok: true, upload: upload.value }
      : { ok: false, message: "That file is not a Spotistats backup." };
  } catch (error) {
    return { ok: false, message: apiFailureMessage(error) };
  }
}

/* ------------------------------------------------------------ API failures */

/** What `POST /api/transfers` refused, in the wizard's terms. */
export type TransferFailure =
  | { readonly kind: "active-jobs"; readonly message: string; readonly limit: number }
  | { readonly kind: "scopes"; readonly service: ServiceId }
  | { readonly kind: "unsupported"; readonly service: ServiceId; readonly capability: string }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "generic"; readonly message: string };

export function transferFailure(error: unknown): TransferFailure {
  if (Schema.is(TooManyActiveJobs)(error)) {
    return {
      kind: "active-jobs",
      message: error.message,
      limit: error.limit,
    };
  }

  if (Schema.is(ServiceScopeMissing)(error)) {
    return { kind: "scopes", service: error.service };
  }

  if (Schema.is(ServiceNotSupported)(error)) {
    return {
      kind: "unsupported",
      service: error.service,
      capability: error.capability,
    };
  }

  if (Schema.is(TransferInvalid)(error)) {
    return { kind: "invalid", message: error.message };
  }

  return { kind: "generic", message: apiFailureMessage(error) };
}
