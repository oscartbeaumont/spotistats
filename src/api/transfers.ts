import { Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import {
  AlbumRef,
  ArtistRef,
  PlaylistRef,
  TrackRef,
} from "~/server/services/model";

import { UpstreamError } from "./errors";
import { JobRecord, TooManyActiveJobsConflict } from "./jobs";
import { ServiceId } from "./services";

/**
 * Library transfers (ARCHITECTURE §7.2).
 *
 * A transfer reads a source library, matches every track in the target's
 * catalog, optionally pauses for a person to decide the uncertain rows, then
 * writes the result. The job itself is a `transfer` (or a `restore` when the
 * source is an uploaded archive), so the Library and job pages need no new
 * branch.
 */

/** Where the items come from: a connected service or a Spotistats archive. */
export const TransferSource = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("service"),
    service: ServiceId,
  }),
  Schema.Struct({
    type: Schema.Literal("archive"),
    /** The id `POST /api/uploads` returned; T21 owns the upload itself. */
    uploadId: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(128),
      Schema.isPattern(/^[A-Za-z0-9_-]+$/),
    ),
  }),
]);

export type TransferSource = typeof TransferSource.Type;

/**
 * Which parts of the source library to move.
 *
 * `"all"` is deliberately different from an empty list: the wizard sends the
 * former when the person checked "all playlists", and the latter is a valid
 * (empty) selection rather than a request for everything.
 */
export const TransferItems = Schema.Struct({
  playlists: Schema.Union([
    Schema.Literal("all"),
    Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 128))).check(
      Schema.isMaxLength(500),
    ),
  ]),
  likedTracks: Schema.Boolean,
  savedAlbums: Schema.Boolean,
  followedArtists: Schema.Boolean,
});

export type TransferItems = typeof TransferItems.Type;

/**
 * The failed rows a retry writes again.
 *
 * The server builds this from the previous job's result and item rows; it is
 * part of the job's params so a restarted Workflow can replay the retry
 * without reading another job's hub. A client cannot usefully forge it: the
 * create handler replaces whatever it receives with the server's own answer.
 */
export const TransferRetryPlan = Schema.Struct({
  playlists: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      name: Schema.String,
      url: Schema.NullOr(Schema.String),
      targetId: Schema.String,
      /** Already chosen target tracks, so a retry never re-matches. */
      tracks: Schema.Array(TrackRef).check(Schema.isMaxLength(10_000)),
    }),
  ).check(Schema.isMaxLength(500)),
  likedTracks: Schema.Array(TrackRef).check(Schema.isMaxLength(10_000)),
  savedAlbums: Schema.Array(AlbumRef).check(Schema.isMaxLength(5_000)),
  followedArtists: Schema.Array(ArtistRef).check(Schema.isMaxLength(5_000)),
});

export type TransferRetryPlan = typeof TransferRetryPlan.Type;

/**
 * `POST /api/transfers`.
 *
 * `retryOf` starts a new job limited to the failed rows of an earlier one
 * (T20 step 8); the source and items are kept so the job page can still show
 * what it was working from, but the workflow only writes the stored failures.
 */
export const TransferParams = Schema.Struct({
  source: TransferSource,
  target: ServiceId,
  items: TransferItems,
  /** Add confident matches automatically; only uncertain rows are asked about. */
  autoAccept: Schema.Boolean,
  playlistPrefix: Schema.optional(
    Schema.String.check(Schema.isMaxLength(100)),
  ),
  retryOf: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  /** Server-built for `retryOf`; see `TransferRetryPlan`. */
  retry: Schema.optional(TransferRetryPlan),
});

export type TransferParams = typeof TransferParams.Type;

/** One row a person can decide in the review step. */
export const ReviewDecision = Schema.Union([
  /** The id of one of the row's candidates, in the target service. */
  Schema.Struct({ choose: Schema.String.check(Schema.isMinLength(1)) }),
  /** A track found through the manual catalog search. */
  Schema.Struct({ manual: TrackRef }),
  Schema.Struct({ skip: Schema.Literal(true) }),
]);

export type ReviewDecision = typeof ReviewDecision.Type;

export const ReviewItemDecision = Schema.Struct({
  /** The item key the JobHub assigned, carried on the live item event. */
  itemKey: Schema.String.check(Schema.isMinLength(1)),
  decision: ReviewDecision,
});

export type ReviewItemDecision = typeof ReviewItemDecision.Type;

/**
 * `POST /api/jobs/:id/review`.
 *
 * Every row in `review` or `missing` must have exactly one decision before the
 * workflow is released; the server validates that and answers 400 otherwise so
 * a half-finished review cannot write a partial library.
 */
export const ReviewSubmission = Schema.Struct({
  decisions: Schema.Array(ReviewItemDecision).check(
    Schema.isBetweenLength(1, 5_000),
  ),
});

export type ReviewSubmission = typeof ReviewSubmission.Type;

/** `GET /api/transfers/sources?service=`: the wizard's checklist. */
export const TransferSourceList = Schema.Struct({
  service: ServiceId,
  playlists: Schema.Array(PlaylistRef),
  /** How many rows each non-playlist category holds, for the checkboxes. */
  counts: Schema.Struct({
    likedTracks: Schema.Finite,
    savedAlbums: Schema.Finite,
    followedArtists: Schema.Finite,
  }),
});

export type TransferSourceList = typeof TransferSourceList.Type;

/** `GET /api/catalog/search`: manual lookup during review. */
export const CatalogSearch = Schema.Struct({
  tracks: Schema.Array(TrackRef),
});

export type CatalogSearch = typeof CatalogSearch.Type;

/** One target item's outcome, as the job page's results list shows it. */
export const TransferResultItem = Schema.Struct({
  kind: Schema.Literals([
    "playlist",
    "liked-tracks",
    "saved-albums",
    "followed-artists",
  ]),
  /** The source item's key, stable across a retry. */
  key: Schema.String,
  name: Schema.String,
  /** The created playlist's URL; null for library-wide writes. */
  url: Schema.NullOr(Schema.String),
  /** The target playlist id, so "Retry failed" can append to the same copy. */
  targetId: Schema.NullOr(Schema.String),
  added: Schema.Finite,
  skipped: Schema.Finite,
  failed: Schema.Array(
    Schema.Struct({
      /**
       * A TrackRef, AlbumRef or ArtistRef, whichever the row was. It is JSON
       * because one result shape carries all four transfer categories.
       */
      track: Schema.Json,
      reason: Schema.String,
    }),
  ),
});

export type TransferResultItem = typeof TransferResultItem.Type;

export const TransferResult = Schema.Struct({
  items: Schema.Array(TransferResultItem),
  added: Schema.Finite,
  skipped: Schema.Finite,
  failed: Schema.Finite,
  /** The job's CSV report, or null when R2 could not be written. */
  reportUrl: Schema.NullOr(Schema.String),
});

export type TransferResult = typeof TransferResult.Type;

/**
 * The transfer target cannot do this category at all (YouTube has no saved
 * albums), or the source cannot read it. Declared rather than a bare 400 so
 * the wizard can say which checkbox to disable.
 */
export class ServiceNotSupported extends Schema.TaggedError<
  ServiceNotSupported,
  { readonly brand: unique symbol }
>()("ServiceNotSupported", {
  service: ServiceId,
  /** The category name, exactly as the UI labels it. */
  capability: Schema.String,
}) {}

/**
 * The connection is missing scopes a transfer needs. The UI runs T11's
 * incremental consent for exactly these scopes, then retries the same request.
 */
export class ServiceScopeMissing extends Schema.TaggedError<
  ServiceScopeMissing,
  { readonly brand: unique symbol }
>()("ServiceScopeMissing", {
  service: ServiceId,
  scopes: Schema.Array(Schema.String),
}) {}

/** A selection this build cannot run, explained without leaking internals. */
export class TransferInvalid extends Schema.TaggedError<
  TransferInvalid,
  { readonly brand: unique symbol }
>()("TransferInvalid", {
  message: Schema.String,
}) {}

const transferErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.Forbidden,
  HttpApiError.NotFound,
  HttpApiError.BadRequest,
  HttpApiError.Conflict,
  HttpApiSchema.status(400)(TransferInvalid),
  HttpApiSchema.status(403)(ServiceScopeMissing),
  HttpApiSchema.status(409)(TooManyActiveJobsConflict),
  HttpApiSchema.status(422)(ServiceNotSupported),
  HttpApiSchema.status(502)(UpstreamError),
] as const;

const JobId = Schema.String.check(Schema.isMinLength(1));

const Csv = HttpApiSchema.asText({ contentType: "text/csv; charset=utf-8" })(
  Schema.String,
);

export const TransferGroup = HttpApiGroup.make("transfers").add(
  HttpApiEndpoint.post("create", "/api/transfers", {
    payload: TransferParams,
    success: JobRecord,
    error: transferErrors,
  }),
  HttpApiEndpoint.get("sources", "/api/transfers/sources", {
    query: { service: ServiceId },
    success: TransferSourceList,
    error: transferErrors,
  }),
  HttpApiEndpoint.get("catalogSearch", "/api/catalog/search", {
    query: {
      service: ServiceId,
      q: Schema.String.check(Schema.isBetweenLength(1, 128)),
      limit: Schema.optional(Schema.FiniteFromString),
    },
    success: CatalogSearch,
    error: transferErrors,
  }),
  HttpApiEndpoint.post("review", "/api/jobs/:id/review", {
    params: { id: JobId },
    payload: ReviewSubmission,
    success: JobRecord,
    error: transferErrors,
  }),
  /** The CSV report written beside the job, downloadable for a day by R2's rule. */
  HttpApiEndpoint.get("report", "/api/jobs/:id/report", {
    params: { id: JobId },
    success: Csv,
    error: transferErrors,
  }),
);
