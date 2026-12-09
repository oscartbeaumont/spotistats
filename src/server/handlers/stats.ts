import { Effect, Schema } from "effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import {
  Api,
  UpstreamError,
  type HistoryExport,
  type StatsRange,
  type TopKind,
  type TopListSource,
  type TopPage,
} from "~/api";
import { csvCell } from "~/lib/download";
import { externalHref } from "~/lib/url";

import type { RankingUnavailable } from "../rankings";
import type { TopRange } from "../services/MusicService";
import { UserStores } from "../userStore/client";

/**
 * The `/api/stats/*` handlers (ARCHITECTURE §12).
 *
 * Every read goes to the account's UserStore over RPC, so the Worker never
 * holds a user's history and one response is always one account's view.
 *
 * The signed-in account is resolved through the injected `resolveAccount`
 * hook rather than read from the request here: sessions land in T05, and this
 * module should not grow a second way to authenticate.
 */

export type StatsAccountResolver<R = never> = (
  request: HttpServerRequest,
) => Effect.Effect<string, HttpApiError.Unauthorized | UpstreamError, R>;

/**
 * A service's native ranking, resolved outside this layer so the stats group
 * keeps its existing dependencies (T30). The Worker entry supplies the
 * implementation; tests that only read history need no upstream plumbing.
 */
export interface RankingRequest {
  readonly accountId: string;
  readonly source: Exclude<TopListSource, "history">;
  readonly kind: TopKind;
  readonly range: TopRange;
  readonly limit: number;
  readonly offset: number;
}

export type RankingsResolver = (
  request: RankingRequest,
) => Effect.Effect<TopPage, RankingUnavailable | UpstreamError>;

/**
 * Lazy artist portraits, resolved outside this layer like the rankings.
 *
 * The resolver owns the store read and the optional catalog lookup, and it
 * must never fail: an unavailable portrait is a missing image, not a failed
 * Top page. The API still declares the stats errors because resolving the
 * session can fail before the resolver is reached.
 */
export interface ArtistImageRequest {
  readonly accountId: string;
  readonly names: readonly string[];
}

export type ArtistImageResolver = (
  request: ArtistImageRequest,
) => Effect.Effect<
  ReadonlyArray<{ readonly name: string; readonly imageUrl: string }>,
  never
>;

/** The safe default: no portraits rather than no list. */
const noArtistImages: ArtistImageResolver = () => Effect.succeed([]);

/**
 * The ranges every native ranking has (services/MusicService.ts). A year is
 * not one of them, so the page disables it for a ranking source rather than
 * silently showing a different period.
 */
const rankingRange = (range: StatsRange): TopRange | null =>
  range === "30d"
    ? "4weeks"
    : range === "6m"
      ? "6months"
      : range === "all"
        ? "alltime"
        : null;

/** An internal wrapper so the RPC's cause stays typed until it is logged. */
class ExportReadFailed extends Schema.TaggedError<
  ExportReadFailed,
  { readonly brand: unique symbol }
>()("ExportReadFailed", {
  message: Schema.String,
  cause: Schema.String,
}) {}

/**
 * Awaits one Durable Object RPC call and maps a transport failure to a 502.
 *
 * The rejection goes to the Worker log (it can name internal ids or SQL) and
 * the response carries only the action that failed, so the browser is told
 * what it can act on.
 */
const read = <A>(
  run: () => PromiseLike<A>,
  message: string,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new ExportReadFailed({
        message,
        cause: cause instanceof Error ? cause.message : String(cause),
      }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`${error.message}: ${error.cause}`),
    ),
    Effect.mapError(
      (error) =>
        new UpstreamError({
          service: "user-store",
          message: error.message,
          status: null,
        }),
    ),
  );

const accountStore = (accountId: string) =>
  Effect.map(UserStores, (stores) => stores.forAccount(accountId));

const rangeOf = (range: StatsRange | undefined): StatsRange => range ?? "all";

/** A bounded integer from a query string, with a sane default. */
const bounded = (
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number =>
  Math.min(
    Math.max(Math.floor(Number.isFinite(value) ? (value ?? fallback) : fallback), minimum),
    maximum,
  );

const offsetOf = (value: number | undefined): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value ?? 0)) : 0;

const exportPageSize = 500;

/**
 * The HttpApi handlers are a bounded fallback for a caller that reaches the
 * router directly; the browser always takes the raw streaming route. Forty
 * pages caps the buffered copy at 20,000 plays instead of the whole history.
 */
const maxBufferedExportPages = 40;

/** One page of the account's canonical plays, in the contract's shape. */
export type ExportPage = {
  readonly rows: readonly HistoryExport["plays"][number][];
  readonly nextCursor: number | null;
};

/** The one RPC the export routes need, so tests can replace it with a double. */
export interface ExportStore {
  readonly exportPlays: (
    cursor: number | null,
    limit: number,
  ) => PromiseLike<ExportPage>;
}

/** The bound the API handlers apply when they are reached directly. */
const exportAll = (store: ExportStore) =>
  Effect.gen(function* () {
    const plays: HistoryExport["plays"][number][] = [];
    let cursor: number | null = null;

    for (let page = 0; page < maxBufferedExportPages; page += 1) {
      const result = yield* read(
        () => store.exportPlays(cursor, exportPageSize),
        "Failed to export plays",
      );

      plays.push(...result.rows);

      if (result.nextCursor === null) return plays;

      cursor = result.nextCursor;
    }

    return yield* new UpstreamError({
      service: "user-store",
      message:
        "This history is too large to prepare here. Download it from Library.",
      status: null,
    });
  });

const csvHeader =
  "Played At (UTC),Title,Artists,Album,Duration (ms),Source,Precision,Service,Service Track ID,URL\n";

const csvLine = (play: HistoryExport["plays"][number]): string =>
  [
    new Date(play.playedAtMs).toISOString(),
    play.track.title,
    play.track.artists.join(", "),
    play.track.album,
    play.track.durationMs,
    play.source,
    play.precision,
    play.track.service,
    play.track.id,
    play.track.url,
  ]
    .map(csvCell)
    .join(",") + "\n";

const toCsv = (plays: readonly HistoryExport["plays"][number][]): string =>
  csvHeader + plays.map(csvLine).join("");

/**
 * The CSV body as it is produced: a header, then one line per play.
 *
 * Each iteration holds one page from `exportPlays`, never the whole history,
 * so a large account streams through the Worker with bounded memory.
 */
async function* csvChunks(store: ExportStore): AsyncGenerator<string> {
  yield csvHeader;

  let cursor: number | null = null;

  for (;;) {
    const page = await store.exportPlays(cursor, exportPageSize);

    for (const play of page.rows) yield csvLine(play);

    if (page.nextCursor === null) return;

    cursor = page.nextCursor;
  }
}

/**
 * The JSON body in the contract's shape, element by element.
 *
 * `playCount` is written last because it is not known until the last page;
 * JSON objects are unordered, so the client's decoder still sees the same
 * object it always has.
 */
async function* jsonChunks(store: ExportStore): AsyncGenerator<string> {
  let count = 0;
  let cursor: number | null = null;

  yield `{"exportedAt":${Date.now()},"plays":[`;

  for (;;) {
    const page = await store.exportPlays(cursor, exportPageSize);

    for (const play of page.rows) {
      yield `${count === 0 ? "" : ","}${JSON.stringify(play)}`;
      count += 1;
    }

    if (page.nextCursor === null) break;

    cursor = page.nextCursor;
  }

  yield `],"playCount":${count}}`;
}

/** Drives an async generator one chunk at a time as the response is pulled. */
const streamOf = (chunks: AsyncGenerator<string>): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let iterator: AsyncIterator<string> | null = null;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      iterator ??= chunks[Symbol.asyncIterator]();

      try {
        const next = await iterator.next();

        if (next.done) {
          controller.close();

          return;
        }

        controller.enqueue(encoder.encode(next.value));
      } catch (cause) {
        // The status and headers are already on the wire, so the only honest
        // ending is an errored body; the cause is logged for the Worker log.
        console.error("History export stream failed", cause);
        controller.error(cause);
      }
    },
    async cancel() {
      await iterator?.return?.();
    },
  });
};

/** The two paths the client and the Library page already download. */
export const exportJsonPath = "/api/stats/export.json";
export const exportCsvPath = "/api/stats/export.csv";

const exportHeaders = (format: "json" | "csv") => ({
  "Content-Type":
    format === "csv"
      ? "text/csv; charset=utf-8"
      : "application/json; charset=utf-8",
  "Content-Disposition": `attachment; filename="spotistats-plays.${format}"`,
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
});

const exportJson = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * The raw history export routes.
 *
 * The response is a `ReadableStream` fed one page at a time, so a history of
 * any size uses one page of Worker memory instead of all of it. The paths and
 * bodies are the ones the client already fetches, so nothing above this layer
 * changes.
 */
export interface HistoryExportRoutes {
  /** `GET /api/stats/export.json|csv`, or null for every other request. */
  readonly handle: (request: Request) => Promise<Response | null>;
}

export interface HistoryExportRouteOptions {
  /** The account behind the session, or null when signed out. */
  readonly resolveAccount: (
    request: Request,
  ) => Effect.Effect<string | null, UpstreamError>;
  /** One account's history store, over RPC in the Worker. */
  readonly store: (accountId: string) => ExportStore;
}

export const createHistoryExportRoutes = (
  options: HistoryExportRouteOptions,
): HistoryExportRoutes => ({
  handle: async (request) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const format =
      pathname === exportCsvPath
        ? "csv"
        : pathname === exportJsonPath
          ? "json"
          : null;

    if (format === null) return null;

    // The HttpApi owns every non-GET answer for these paths, so a write still
    // gets its declared 405 rather than a misleading stream of the history.
    if (request.method !== "GET") return null;

    let accountId: string | null;

    try {
      accountId = await Effect.runPromise(options.resolveAccount(request));
    } catch (cause) {
      console.error("Could not resolve the session for a history export", cause);

      return exportJson(
        {
          _tag: "UpstreamError",
          service: "user-store",
          message: "Your history could not be exported. Try again.",
          status: null,
        },
        502,
      );
    }

    if (accountId === null) {
      return exportJson({ _tag: "Unauthorized" }, 401);
    }

    const store = options.store(accountId);
    const body =
      format === "csv" ? streamOf(csvChunks(store)) : streamOf(jsonChunks(store));

    return new Response(body, {
      status: 200,
      headers: exportHeaders(format),
    });
  },
});

export const StatsGroupLive = <R = never>(
  resolveAccount: StatsAccountResolver<R>,
  rankings?: RankingsResolver,
  artistImageResolver?: ArtistImageResolver,
) =>
  HttpApiBuilder.group(Api, "stats", (handlers) =>
    handlers
      .handle("insights", ({ request, query }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));

          return yield* read(
            () =>
              store.insights({
                range: rangeOf(query.range),
                fromDay: query.from ?? null,
                toDay: query.to ?? null,
              }),
            "Failed to read listening insights",
          );
        }),
      )
      .handle("weeks", ({ request, query }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));

          return yield* read(
            () =>
              store.weeklyHistory({
                cursor: query.cursor ?? null,
                limit: bounded(query.limit, 12, 1, 52),
              }),
            "Failed to read weekly listening",
          );
        }),
      )
      .handle("week", ({ request, params }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));
          const week = yield* read(
            () => store.weeklyInsights(params.weekStart),
            "Failed to read the week's listening",
          );

          if (week === null) return yield* new HttpApiError.BadRequest({});

          return week;
        }),
      )
      .handle("top", ({ request, params, query }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const range = rangeOf(query.range);
          const source = query.source ?? "history";
          const limit = bounded(query.limit, 25, 1, 100);
          const offset = offsetOf(query.offset);

          if (source !== "history") {
            const nativeRange = rankingRange(range);

            if (rankings === undefined || nativeRange === null) {
              return yield* new HttpApiError.BadRequest({});
            }

            return yield* rankings({
              accountId,
              source,
              kind: params.kind,
              range: nativeRange,
              limit,
              offset,
            }).pipe(
              // The page only offers a connected service, so an unconnected
              // one is a bad request rather than an upstream outage.
              Effect.catchTag("RankingUnavailable", () =>
                Effect.fail(new HttpApiError.BadRequest({})),
              ),
            );
          }

          const store = yield* accountStore(accountId);

          return yield* read(
            () =>
              store.top({
                kind: params.kind,
                range,
                fromDay: query.from ?? null,
                toDay: query.to ?? null,
                limit,
                offset,
              }),
            "Failed to read the top list",
          );
        }),
      )
      .handle("recent", ({ request, query }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));

          return yield* read(
            () => store.recent(bounded(query.limit, 20, 1, 100)),
            "Failed to read recent plays",
          );
        }),
      )
      .handle("artistImages", ({ request, payload }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          // Trim and de-duplicate before the resolver sees them, so one row
          // shown twice cannot spend the lookup twice.
          const names = [
            ...new Set(
              payload.names
                .map((name) => name.trim())
                .filter((name) => name !== "" && name.length <= 200),
            ),
          ].slice(0, 50);

          if (names.length === 0) return { images: [] };

          // The resolver is declared total, but a defect must still leave the
          // page with its list rather than a 500.
          const resolved = yield* (artistImageResolver ?? noArtistImages)({
            accountId,
            names,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Artist image resolution failed", cause).pipe(
                Effect.as(
                  [] as ReadonlyArray<{
                    readonly name: string;
                    readonly imageUrl: string;
                  }>,
                ),
              ),
            ),
          );
          const seen = new Set<string>();
          const images: Array<{ name: string; imageUrl: string }> = [];

          for (const image of resolved) {
            const key = image.name.trim().toLowerCase();
            const imageUrl = externalHref(image.imageUrl);

            if (key === "" || imageUrl === undefined || seen.has(key)) continue;

            seen.add(key);
            images.push({ name: image.name, imageUrl });
          }

          return { images };
        }),
      )
      .handle("exportJson", ({ request }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));
          const plays = yield* exportAll(store);

          return {
            exportedAt: Date.now(),
            playCount: plays.length,
            plays,
          } satisfies HistoryExport;
        }),
      )
      .handle("exportCsv", ({ request }) =>
        Effect.gen(function* () {
          const store = yield* accountStore(yield* resolveAccount(request));
          const plays = yield* exportAll(store);

          return toCsv(plays);
        }),
      ),
  );
