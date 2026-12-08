import { Context, Effect, Layer, Option, Schema, Stream } from "effect";

import type { TopKind, TopListSource, TopPage } from "~/api";
import { UpstreamError } from "~/api";

import { Identities } from "./db/identities";
import { isServiceId } from "./services/model";
import type { TopItem, TopRange, TopSource } from "./services/MusicService";
import { MusicServices } from "./services/registry";
import { IdentityTokens } from "./services/tokens";

/**
 * A service's own ranking, the one part of Top music that does not come from
 * the UserStore (ARCHITECTURE §6.3, §12).
 *
 * Only Spotify and Last.fm have a full set of native rankings. The result is
 * shaped like a history page so the page renders one kind of row, but the play
 * counts are absent: the service ranks what it chooses to show, and we never
 * invent a count for it.
 */

export type RankingService = Extract<TopListSource, "spotify" | "lastfm">;

export interface RankingQuery {
  readonly service: RankingService;
  readonly kind: TopKind;
  readonly range: TopRange;
  readonly limit: number;
  readonly offset: number;
}

/**
 * Why a ranking could not be read. `not-connected` is a client mistake (the
 * page only offers connected services), while `unsupported` means the build
 * has no implementation or the service has no rankings.
 */
export class RankingUnavailable extends Schema.TaggedError<
  RankingUnavailable,
  { readonly brand: unique symbol }
>()(
  "RankingUnavailable",
  {
    service: Schema.String,
    reason: Schema.Literals(["not-connected", "unsupported"]),
  },
) {}

export interface RankingsService {
  readonly top: (
    accountId: string,
    query: RankingQuery,
  ) => Effect.Effect<TopPage, RankingUnavailable | UpstreamError>;
}

const serviceOf = (error: unknown, fallback: RankingService): string =>
  typeof error === "object" &&
  error !== null &&
  "service" in error &&
  isServiceId(String(error.service))
    ? String(error.service)
    : fallback;

/** The service abstraction's failures, as the API's one upstream error. */
const upstreamFailure = (
  service: RankingService,
  error: unknown,
): UpstreamError =>
  new UpstreamError({
    service: serviceOf(error, service),
    message:
      typeof error === "object" && error !== null && "message" in error
        ? String(error.message)
        : "The service could not return its ranking.",
    status:
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : null,
  });

const joinArtists = (artists: readonly string[]): string | null =>
  artists.length === 0 ? null : artists.join(", ");

/** One service item in the history page's row shape. */
const rowOf = (item: TopItem): TopPage["rows"][number] => {
  if (item.kind === "track") {
    return {
      type: "track",
      service: item.track.service,
      trackId: item.track.id,
      name: item.track.title,
      artistNames: joinArtists(item.track.artists),
      album: item.track.album ?? null,
      imageUrl: item.track.imageUrl ?? null,
      externalUrl: item.track.url ?? null,
      listens: null,
    };
  }

  if (item.kind === "artist") {
    return {
      type: "artist",
      service: item.artist.service,
      name: item.artist.name,
      imageUrl: item.artist.imageUrl ?? null,
      externalUrl: item.artist.url ?? null,
      listens: null,
      tracks: null,
    };
  }

  return {
    type: "album",
    service: item.album.service,
    name: item.album.title,
    artistNames: joinArtists(item.album.artists),
    imageUrl: item.album.imageUrl ?? null,
    externalUrl: item.album.url ?? null,
    listens: null,
    tracks: null,
  };
};

const make = Effect.gen(function* () {
  const identities = yield* Identities;
  const music = yield* MusicServices;
  const tokens = yield* IdentityTokens;

  const top = (
    accountId: string,
    query: RankingQuery,
  ): Effect.Effect<TopPage, RankingUnavailable | UpstreamError> =>
    Effect.gen(function* () {
      const connections = yield* identities
        .listByAccount(accountId)
        .pipe(Effect.mapError((error) => upstreamFailure(query.service, error)));
      const identity = connections.find(
        (candidate) => candidate.service === query.service,
      );

      if (identity === undefined) {
        return yield* new RankingUnavailable({
          service: query.service,
          reason: "not-connected",
        });
      }

      const service = yield* music.get(query.service).pipe(
        Effect.mapError(
          (error) =>
            new RankingUnavailable({
              service: query.service,
              reason:
                error._tag === "ServiceDisabled" ||
                error._tag === "ServiceNotSupported"
                  ? "unsupported"
                  : "not-connected",
            }),
        ),
      );

      const source: TopSource | null = Option.getOrNull(service.top);

      if (source === null) {
        return yield* new RankingUnavailable({
          service: query.service,
          reason: "unsupported",
        });
      }

      const access = yield* tokens
        .get(identity)
        .pipe(Effect.mapError((error) => upstreamFailure(query.service, error)));
      const connection = {
        identityId: identity.id,
        externalUserId: identity.externalUserId,
        accessToken: access.accessToken,
        scopes: identity.scopes.split(/\s+/).filter((scope) => scope !== ""),
      };
      const page = yield* source
        .top(connection, {
          kind: query.kind,
          range: query.range,
          limit: query.limit,
          offset: query.offset,
        })
        .pipe(
          Stream.runHead,
          Effect.map((head) => (Option.isSome(head) ? head.value : null)),
          Effect.mapError((error) => upstreamFailure(query.service, error)),
        );

      if (page === null) {
        return {
          kind: query.kind,
          source: query.service,
          rows: [],
          hasMore: false,
          nextOffset: null,
          total: null,
        } satisfies TopPage;
      }

      return {
        kind: query.kind,
        source: query.service,
        rows: page.items.map(rowOf),
        hasMore: page.nextOffset !== null,
        nextOffset: page.nextOffset,
        total: null,
      } satisfies TopPage;
    });

  return { top } satisfies RankingsService;
});

export class Rankings extends Context.Service<Rankings, RankingsService>()(
  "spotistats/Rankings",
) {
  static readonly layer: Layer.Layer<
    Rankings,
    never,
    Identities | MusicServices | IdentityTokens
  > = Layer.effect(this, make);
}