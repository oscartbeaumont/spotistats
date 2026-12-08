import { Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { ArchiveCounts } from "./archive";
import { UpstreamError } from "./errors";
import { JobRecord, TooManyActiveJobsConflict } from "./jobs";
import { ServiceId } from "./services";
import { ServiceNotSupported, ServiceScopeMissing } from "./transfers";

/**
 * Library backups and restore uploads (ARCHITECTURE §7.3, T21).
 *
 * A backup is a normal job: it starts a `BackupWorkflow`, appears in the jobs
 * list and is downloaded from the same id. The download and the upload are
 * raw routes beside this contract because one streams a gzipped object and the
 * other accepts `multipart/form-data`; neither fits an `HttpApi` body.
 */

/** Which parts of the library a backup carries. History comes from UserStore. */
export const BackupInclude = Schema.Struct({
  playlists: Schema.Boolean,
  likedTracks: Schema.Boolean,
  savedAlbums: Schema.Boolean,
  followedArtists: Schema.Boolean,
  /** Every canonical play, all sources merged (ARCHITECTURE §4). */
  history: Schema.Boolean,
});

export type BackupInclude = typeof BackupInclude.Type;

export const BackupParams = Schema.Struct({
  service: ServiceId,
  include: BackupInclude,
});

export type BackupParams = typeof BackupParams.Type;

/** What a finished backup produced, stored on the job as its result. */
export const BackupResult = Schema.Struct({
  service: ServiceId,
  /** The download filename, also sent as `Content-Disposition`. */
  filename: Schema.String,
  downloadUrl: Schema.String,
  /** The gzipped object's size. */
  bytes: Schema.Finite,
  counts: ArchiveCounts,
});

export type BackupResult = typeof BackupResult.Type;

/** The answer to a successful `POST /api/uploads`. */
export const UploadResult = Schema.Struct({
  uploadId: Schema.String,
  /** The uploaded file's original name, for the confirmation line. */
  filename: Schema.String,
  /** The stored JSON's size, after decompression when the file was gzipped. */
  bytes: Schema.Finite,
  source: Schema.Struct({
    service: ServiceId,
    displayName: Schema.NullOr(Schema.String),
  }),
  createdAt: Schema.String,
  counts: ArchiveCounts,
});

export type UploadResult = typeof UploadResult.Type;

/** Nothing selected; the wizard's "Back up" button stays disabled anyway. */
export class BackupInvalid extends Schema.TaggedError<
  BackupInvalid,
  { readonly brand: unique symbol }
>()("BackupInvalid", {
  message: Schema.String,
}) {}

const backupErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  HttpApiError.BadRequest,
  HttpApiSchema.status(400)(BackupInvalid),
  HttpApiSchema.status(403)(ServiceScopeMissing),
  HttpApiSchema.status(409)(TooManyActiveJobsConflict),
  HttpApiSchema.status(422)(ServiceNotSupported),
  HttpApiSchema.status(502)(UpstreamError),
] as const;

/**
 * `POST /api/backups` starts the workflow.
 *
 * `GET /api/backups/:jobId/download` is the raw route beside it: it answers
 * with the R2 object's own stream and a `Content-Disposition` filename, which
 * an encoded `HttpApi` success schema cannot carry without buffering the
 * archive in memory.
 */
export const BackupGroup = HttpApiGroup.make("backups").add(
  HttpApiEndpoint.post("create", "/api/backups", {
    payload: BackupParams,
    success: JobRecord,
    error: backupErrors,
  }),
);

/** The path the raw download route owns; kept here so both sides agree. */
export const backupDownloadPath = (jobId: string): string =>
  `/api/backups/${encodeURIComponent(jobId)}/download`;

/**
 * Matches `/api/backups/:jobId/download` and returns the job id.
 *
 * The segment is percent-decoded, so malformed escapes (a hand-edited URL, a
 * scanner probing the path) are "not this route" rather than a thrown error
 * that the middleware would turn into a 500.
 */
export const parseBackupDownloadPath = (pathname: string): string | null => {
  const match = /^\/api\/backups\/([^/]+)\/download\/?$/.exec(pathname);

  if (match === null) return null;

  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    return null;
  }
};

/** The one path the raw upload route owns. */
export const uploadsPath = "/api/uploads";
