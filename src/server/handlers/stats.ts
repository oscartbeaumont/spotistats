import { Effect } from "effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api, UpstreamError, type HistoryExport, type StatsRange } from "~/api";
import { csvCell } from "~/lib/download";

import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";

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

const storeFailure = (message: string) => (cause: unknown) =>
  new UpstreamError({
    service: "user-store",
    message: `${message}: ${String(cause)}`,
    status: null,
  });

/** Awaits one Durable Object RPC call and maps a transport failure to a 502. */
const read = <A>(
  run: () => PromiseLike<A>,
  message: string,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: storeFailure(message),
  });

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

/** Reads every canonical play, one page at a time, so the response is complete. */
const exportAll = (store: DurableObjectStub<UserStore>) =>
  Effect.gen(function* () {
    const plays: HistoryExport["plays"][number][] = [];
    let cursor: number | null = null;

    for (;;) {
      const page = yield* read(
        () => store.exportPlays(cursor, exportPageSize),
        "Failed to export plays",
      );

      plays.push(...page.rows);

      if (page.nextCursor === null) return plays;

      cursor = page.nextCursor;
    }
  });

const csvHeader =
  "Played At (UTC),Title,Artists,Album,Duration (ms),Source,Precision,Service,Service Track ID,URL\n";

const toCsv = (plays: readonly HistoryExport["plays"][number][]): string => {
  const lines = plays.map((play) =>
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
      .join(","),
  );

  return lines.length === 0 ? csvHeader : `${csvHeader}${lines.join("\n")}\n`;
};

export const StatsGroupLive = <R = never>(
  resolveAccount: StatsAccountResolver<R>,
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
          const store = yield* accountStore(yield* resolveAccount(request));

          return yield* read(
            () =>
              store.top({
                kind: params.kind,
                range: rangeOf(query.range),
                fromDay: query.from ?? null,
                toDay: query.to ?? null,
                limit: bounded(query.limit, 25, 1, 100),
                offset: offsetOf(query.offset),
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
