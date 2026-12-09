import { Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { MAX_IMPORT_BATCH } from "~/lib/importLimits";
import { HistoryPlay, type PlaySource } from "~/server/services/model";

import { UpstreamError } from "./errors";
import { JobRecord, TooManyActiveJobsConflict } from "./jobs";
import { ServiceId } from "./services";

/**
 * File history imports (ARCHITECTURE §7.4).
 *
 * The browser parse is the expensive part: a Spotify holder can be hundreds of
 * megabytes, so the Web Worker normalises the file and the main thread posts
 * batches of 2,000 plays. These endpoints only validate one batch, write it to
 * the account's UserStore and publish progress; the job row in D1 is what a
 * closed tab comes back to.
 *
 * The job's `kind` stays `import` so the Library and Job pages need no new
 * branch. `params.kind` says which file format produced it, because that is
 * what selects the play source and makes "delete plays from this source" work
 * per import type.
 */

/** The file formats a person can upload. */
export const ImportKind = Schema.Literals([
  "spotify-extended",
  "apple-activity",
  "youtube-takeout",
  "archive",
  "csv",
]);

export type ImportKind = typeof ImportKind.Type;

/**
 * The play source each format writes.
 *
 * A file play is deliberately a different source from the same service's API
 * history: the exact file timestamps beat an approximate poll, and deleting a
 * file import must not also delete the service's synced plays (ARCHITECTURE §4).
 */
export const importSources = {
  "spotify-extended": "file:spotify-extended",
  "apple-activity": "file:apple-activity",
  "youtube-takeout": "file:youtube-takeout",
  archive: "file:archive",
  csv: "file:csv",
} as const satisfies Record<ImportKind, PlaySource>;

/**
 * How a generic CSV's columns map to a play.
 *
 * The headers are the person's own; T31's mapping step collects them. `service`
 * is optional because a plain CSV usually does not name where it came from, and
 * the play's source already records that it arrived as a file.
 */
export const CsvMapping = Schema.Struct({
  title: Schema.String.check(Schema.isBetweenLength(1, 128)),
  artist: Schema.String.check(Schema.isBetweenLength(1, 128)),
  album: Schema.optional(Schema.NullOr(Schema.String)),
  playedAt: Schema.String.check(Schema.isBetweenLength(1, 128)),
  msPlayed: Schema.optional(Schema.NullOr(Schema.String)),
  service: Schema.optional(ServiceId),
});

export type CsvMapping = typeof CsvMapping.Type;

/**
 * `POST /api/imports`: start one import job.
 *
 * The client has already detected the format, so the job records it rather
 * than guessing again on the server. A resumed import creates a new job only
 * when the old one is finished; otherwise it keeps the original job id and
 * continues after the last acknowledged batch.
 */
export const CreateImport = Schema.Struct({
  kind: ImportKind,
  fileName: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, 255)),
  ),
  mapping: Schema.optional(CsvMapping),
});

export type CreateImport = typeof CreateImport.Type;

/** The largest batch a Worker should hold while one Durable Object call runs. */
export { MAX_IMPORT_BATCH };

/**
 * One batch of normalised plays.
 *
 * `bytesRead` and `bytesTotal` are the client's progress through the file,
 * which is the only total known while streaming a zip: rows are only counted as
 * they arrive. A `bytesTotal` of 0 means the format could not report one, and
 * the UI shows rows instead of a percentage.
 */
export const ImportBatch = Schema.Struct({
  /** Zero-based; a resumed run skips every batch before it. */
  index: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  bytesRead: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  bytesTotal: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  plays: Schema.Array(HistoryPlay).check(
    Schema.isMaxLength(MAX_IMPORT_BATCH),
  ),
});

export type ImportBatch = typeof ImportBatch.Type;

export const ImportBatchResult = Schema.Struct({
  index: Schema.Finite,
  inserted: Schema.Finite,
  duplicates: Schema.Finite,
  skipped: Schema.Finite,
});

export type ImportBatchResult = typeof ImportBatchResult.Type;

/**
 * `POST /api/imports/:jobId/complete`.
 *
 * A failure is part of the same request so a file that turns out to be
 * unsupported still finishes its job with a readable error instead of leaving
 * a row that runs until someone cancels it.
 */
export const ImportComplete = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    batches: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    inserted: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    duplicates: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    skipped: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.String.check(Schema.isBetweenLength(1, 2_000)),
  }),
]);

export type ImportComplete = typeof ImportComplete.Type;

/** The result stored on a successful import job. */
export const ImportResult = Schema.Struct({
  batches: Schema.Finite,
  inserted: Schema.Finite,
  duplicates: Schema.Finite,
  skipped: Schema.Finite,
});

export type ImportResult = typeof ImportResult.Type;

const importErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  HttpApiError.BadRequest,
  HttpApiError.Conflict,
  HttpApiSchema.status(409)(TooManyActiveJobsConflict),
  HttpApiSchema.status(502)(UpstreamError),
] as const;

/**
 * `POST /api/imports/lastfm/backfill`: start a full scrobble import.
 *
 * The identity is optional because most accounts have one Last.fm connection;
 * naming it lets a client backfill a second linked account explicitly.
 */
export const LastfmBackfillRequest = Schema.Struct({
  identityId: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
});

export type LastfmBackfillRequest = typeof LastfmBackfillRequest.Type;

/**
 * The job params a Last.fm backfill stores.
 *
 * The job is an `import` (so Library and the job page need no new branch) and
 * this payload says which importer it is and which connection to read.
 */
export const LastfmBackfillJob = Schema.Struct({
  kind: Schema.Literal("lastfm-backfill"),
  identityId: Schema.String,
});

export type LastfmBackfillJob = typeof LastfmBackfillJob.Type;

const JobId = Schema.String.check(Schema.isMinLength(1));

export const ImportGroup = HttpApiGroup.make("imports").add(
  HttpApiEndpoint.post("create", "/api/imports", {
    payload: CreateImport,
    success: JobRecord,
    error: importErrors,
  }),
  HttpApiEndpoint.post("batches", "/api/imports/:jobId/batches", {
    params: { jobId: JobId },
    payload: ImportBatch,
    success: ImportBatchResult,
    error: importErrors,
  }),
  HttpApiEndpoint.post("complete", "/api/imports/:jobId/complete", {
    params: { jobId: JobId },
    payload: ImportComplete,
    success: JobRecord,
    error: importErrors,
  }),
  HttpApiEndpoint.post("lastfmBackfill", "/api/imports/lastfm/backfill", {
    payload: LastfmBackfillRequest,
    success: JobRecord,
    error: importErrors,
  }),
);
