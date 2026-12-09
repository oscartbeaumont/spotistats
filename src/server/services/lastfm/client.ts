import { Effect, Option, Schema } from "effect";

import type { Priority } from "../../limiter/bucket";
import type { UpstreamService } from "../../limiter/client";
import {
  ServiceRateLimited,
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "../errors";
import type {
  ServiceConnection,
  ServiceIdentity,
  TopItem,
  TopKind,
  TopRange,
} from "../MusicService";
import type { TrackRef } from "../model";
import { signedParams } from "./signature";
import {
  ErrorResponse,
  LovedTracksResponse,
  LoveResponse,
  RecentTracksResponse,
  SessionResponse,
  TopAlbumsResponse,
  TopArtistsResponse,
  TopTracksResponse,
  UserInfoResponse,
  lovedPage,
  recentPage,
  topAlbumRef,
  topArtistRef,
  topTrackRef,
  trackRef,
} from "./schemas";

/**
 * The Last.fm Web API client (ARCHITECTURE §6, §7.4).
 *
 * One place builds every request, signs it, runs it through the shared
 * UpstreamLimiter and maps Last.fm's numeric error codes to our declared
 * failures. The service object above uses this client, and the Last.fm
 * backfill workflow calls the same page reads directly so each page can be a
 * cached Workflow step.
 *
 * Last.fm asks every caller to identify itself, so the User-Agent is fixed
 * here rather than supplied per call.
 */

export const userAgent = "Spotistats/1.0 (+https://spotistats.otbeaumont.me)";

const apiRoot = "https://ws.audioscrobbler.com/2.0/";

/** The page size ARCHITECTURE §7.4 fixes for backfill (Last.fm's maximum). */
export const historyPageSize = 200;

/** Last.fm's ranking periods, for the ranges the shared model names. */
export const topPeriods = {
  "4weeks": "1month",
  "6months": "6month",
  alltime: "overall",
} as const satisfies Record<TopRange, string>;

export interface LastfmConfig {
  readonly apiKey: string;
  readonly sharedSecret: string;
  /** The limiter client, built once from the Worker's binding. */
  readonly upstream: UpstreamService;
}

interface CallSpec {
  readonly method: string;
  readonly params?: Readonly<Record<string, string>>;
  /** Sign the call; every call carrying `sk` is signed. */
  readonly signed?: boolean;
  readonly post?: boolean;
  readonly priority: Priority;
}

const service = "lastfm" as const;

const unauthorizedCodes = new Set([4, 9, 17]);

const detailLimit = 500;

const detail = (body: string): string => {
  const trimmed = body.trim();

  return trimmed.length <= detailLimit
    ? trimmed
    : `${trimmed.slice(0, detailLimit)}…`;
};

const retryAfterMs = (header: string | null): number => {
  if (header === null) return 0;

  const seconds = Number(header);

  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const date = Date.parse(header);

  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
};

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  body: unknown,
): Effect.Effect<S["Type"], ServiceUpstreamError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError(
      (error) =>
        new ServiceUpstreamError({
          service,
          status: null,
          message: `Unexpected Last.fm response: ${error.message}`,
        }),
    ),
  );

/** One failure, from Last.fm's numeric code or the transport's status. */
const failureOf = (
  status: number,
  code: number | null,
  message: string,
  retryAfter: number,
): ServiceError => {
  if (code !== null) {
    if (code === 29) return new ServiceRateLimited({ retryAfterMs: retryAfter });

    if (unauthorizedCodes.has(code)) {
      return new ServiceUnauthorized({
        service,
        message: `Last.fm rejected the session key: ${message}`,
      });
    }

    return new ServiceUpstreamError({
      service,
      status,
      message: `Last.fm error ${code}: ${message}`,
    });
  }

  if (status === 429) return new ServiceRateLimited({ retryAfterMs: retryAfter });

  if (status === 401) {
    return new ServiceUnauthorized({
      service,
      message: "Last.fm rejected the session key",
    });
  }

  return new ServiceUpstreamError({ service, status, message });
};

interface RecentOptions {
  readonly page?: number;
  /** Lower bound, in seconds, for incremental sync. */
  readonly from?: number;
  /**
   * Upper bound, in seconds, for a stable page window. A backfill pins this at
   * its probe time so scrobbles added mid-run cannot shift page boundaries.
   */
  readonly to?: number;
  readonly limit?: number;
  readonly priority?: Priority;
}

/**
 * The `user.getRecentTracks` parameters, bounded only when asked.
 *
 * A request is either an incremental read (`from`) or a stable backfill
 * window (`to`); no caller asks for both, so `to` wins if one ever did.
 */
const recentParams = (
  connection: ServiceConnection,
  options: RecentOptions,
) => {
  const base = {
    user: connection.externalUserId,
    limit: String(options.limit ?? historyPageSize),
    page: String(options.page ?? 1),
    extended: "1",
    sk: connection.accessToken,
  };

  if (options.to !== undefined) {
    return { ...base, to: String(Math.floor(options.to)) };
  }

  if (options.from !== undefined) {
    return { ...base, from: String(Math.floor(options.from)) };
  }

  return base;
};

const parseBody = async (response: Response): Promise<Schema.Json> => {
  const text = await response.text();

  if (text.trim() === "") return null;

  // SAFETY: `JSON.parse` returns JSON by construction; a malformed body
  // rejects instead of resolving.
  return JSON.parse(text) as Schema.Json;
};

const make = (config: LastfmConfig) => {
  /**
   * One request, one limiter allowance.
   *
   * The body is read even on an error status because Last.fm reports its
   * numeric code there (often with HTTP 403), and the code is what decides
   * between a rate limit, a revoked session and a plain upstream failure.
   */
  const call = <S extends Schema.ConstraintDecoder<unknown>>(
    spec: CallSpec,
    schema: S,
  ): Effect.Effect<S["Type"], ServiceError> => {
    const params = {
      method: spec.method,
      api_key: config.apiKey,
      ...spec.params,
    };
    const withSignature =
      spec.signed === true
        ? signedParams(params, config.sharedSecret)
        : params;
    const encoded = new URLSearchParams({ ...withSignature, format: "json" });
    // A POST sends the parameters as a form body, so the content type has to
    // name the encoding; a GET puts them in the query string.
    const headers = new Headers({ "User-Agent": userAgent });

    if (spec.post === true) {
      headers.set("content-type", "application/x-www-form-urlencoded");
    }

    const request = new Request(
      spec.post === true ? apiRoot : `${apiRoot}?${encoded.toString()}`,
      {
        method: spec.post === true ? "POST" : "GET",
        headers,
        body: spec.post === true ? encoded.toString() : undefined,
      },
    );

    const attempt = Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: () => fetch(request.clone() as Parameters<typeof fetch>[0]),
        catch: (cause) =>
          new ServiceUpstreamError({
            service,
            status: null,
            message: `Last.fm request failed: ${String(cause)}`,
          }),
      });
      const retryAfter = retryAfterMs(response.headers.get("Retry-After"));
      const body = yield* Effect.tryPromise({
        try: () => parseBody(response),
        catch: (cause) =>
          new ServiceUpstreamError({
            service,
            status: response.status,
            message: `Last.fm returned an unreadable body: ${String(cause)}`,
          }),
      });
      const reported = Option.getOrNull(
        Schema.decodeUnknownOption(ErrorResponse)(body),
      );

      if (reported !== null) {
        const code = Number(reported.error);

        return yield* failureOf(
          response.status,
          Number.isFinite(code) ? code : null,
          reported.message ?? "no message",
          retryAfter,
        );
      }

      if (!response.ok) {
        return yield* failureOf(
          response.status,
          null,
          `Last.fm failed (${response.status}): ${detail(String(body ?? ""))}`,
          retryAfter,
        );
      }

      return yield* decode(schema, body);
    });

    return config.upstream.call(
      service,
      { cost: 1, priority: spec.priority },
      attempt,
    );
  };

  const session = (token: string) =>
    call(
      {
        method: "auth.getSession",
        params: { token },
        signed: true,
        priority: "interactive",
      },
      SessionResponse,
    ).pipe(Effect.map((response) => response.session));

  /** `user.getInfo` with only a session key answers for the signed-in user. */
  const userInfo = (sessionKey: string) =>
    call(
      {
        method: "user.getInfo",
        params: { sk: sessionKey },
        signed: true,
        priority: "interactive",
      },
      UserInfoResponse,
    ).pipe(
      Effect.map(
        (response): ServiceIdentity => ({
          externalUserId: response.user.name,
          displayName: response.user.realname ?? response.user.name,
          email: null,
          emailVerified: false,
          avatarUrl:
            response.user.image?.findLast(
              (image) => image["#text"] !== "",
            )?.["#text"] ?? null,
        }),
      ),
    );

  /** One page of scrobbles, newest first within the page. */
  const recent = (
    connection: ServiceConnection,
    options: RecentOptions = {},
  ) =>
    call(
      {
        method: "user.getRecentTracks",
        params: recentParams(connection, options),
        signed: true,
        priority: options.priority ?? "sync",
      },
      RecentTracksResponse,
    ).pipe(Effect.map(recentPage));

  /** The now-playing entry, when Last.fm reports one. */
  const nowPlaying = (connection: ServiceConnection) =>
    call(
      {
        method: "user.getRecentTracks",
        params: {
          user: connection.externalUserId,
          limit: "1",
          extended: "1",
          sk: connection.accessToken,
        },
        signed: true,
        priority: "interactive",
      },
      RecentTracksResponse,
    ).pipe(
      Effect.map((response) => {
        const track = (response.recenttracks.track ?? [])[0];

        if (track === undefined || track["@attr"]?.nowplaying !== "true") {
          return Option.none();
        }

        return Option.some({
          track: trackRef(track),
          isPlaying: true,
        });
      }),
    );

  const loved = (
    connection: ServiceConnection,
    page: number,
    limit = historyPageSize,
  ) =>
    call(
      {
        method: "user.getLovedTracks",
        params: {
          user: connection.externalUserId,
          limit: String(limit),
          page: String(page),
          sk: connection.accessToken,
        },
        signed: true,
        priority: "bulk",
      },
      LovedTracksResponse,
    ).pipe(Effect.map(lovedPage));

  const top = (
    connection: ServiceConnection,
    kind: TopKind,
    range: TopRange,
    limit: number,
    page: number,
  ): Effect.Effect<
    { readonly items: readonly TopItem[]; readonly totalPages: number },
    ServiceError
  > => {
    const params = {
      user: connection.externalUserId,
      period: topPeriods[range],
      limit: String(limit),
      page: String(page),
      sk: connection.accessToken,
    };

    switch (kind) {
      case "tracks":
        return call(
          {
            method: "user.getTopTracks",
            params,
            signed: true,
            priority: "interactive",
          },
          TopTracksResponse,
        ).pipe(
          Effect.map((response) => ({
            items: (response.toptracks.track ?? []).map(
              (track): TopItem => ({ kind: "track", track: topTrackRef(track) }),
            ),
            totalPages: Number(response.toptracks["@attr"].totalPages) || 0,
          })),
        );
      case "artists":
        return call(
          {
            method: "user.getTopArtists",
            params,
            signed: true,
            priority: "interactive",
          },
          TopArtistsResponse,
        ).pipe(
          Effect.map((response) => ({
            items: (response.topartists.artist ?? []).map(
              (artist): TopItem => ({
                kind: "artist",
                artist: topArtistRef(artist),
              }),
            ),
            totalPages: Number(response.topartists["@attr"].totalPages) || 0,
          })),
        );
      case "albums":
        return call(
          {
            method: "user.getTopAlbums",
            params,
            signed: true,
            priority: "interactive",
          },
          TopAlbumsResponse,
        ).pipe(
          Effect.map((response) => ({
            items: (response.topalbums.album ?? []).map(
              (album): TopItem => ({ kind: "album", album: topAlbumRef(album) }),
            ),
            totalPages: Number(response.topalbums["@attr"].totalPages) || 0,
          })),
        );
    }
  };

  const love = (connection: ServiceConnection, track: TrackRef) =>
    call(
      {
        method: "track.love",
        params: {
          track: track.title,
          artist: track.artists[0] ?? "",
          sk: connection.accessToken,
        },
        signed: true,
        post: true,
        priority: "interactive",
      },
      LoveResponse,
    ).pipe(Effect.asVoid);

  return { session, userInfo, recent, loved, top, love, nowPlaying };
};

export type LastfmClient = ReturnType<typeof make>;

export const lastfmClient = (config: LastfmConfig): LastfmClient => make(config);
