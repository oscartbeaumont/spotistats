import { Effect, Option, Schema, Stream } from "effect";

import type { Priority } from "../../limiter/bucket";
import {
  Upstream,
  type LimiterSource,
  type UpstreamOptions,
} from "../../limiter/client";
import { youtubeCost } from "../../limiter/config";
import { nextPacificMidnightMs } from "../../limiter/pacific";
import { normalise } from "~/lib/matching";

import { defineMusicService } from "../capabilities";
import {
  ServiceNotSupported,
  ServiceQuotaExhausted,
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "../errors";
import {
  isAuthorizationRejection,
  isClientCredentialFailure,
} from "~/lib/authorization";

import { serviceFetch, serviceRequest } from "../http";
import type {
  Catalog,
  CatalogQuery,
  LibraryReader,
  LibraryWriter,
  MusicService,
  NewPlaylist,
  OAuthProvider,
  OAuthTokens,
  ServiceConnection,
  ServiceIdentity,
} from "../MusicService";
import type { ArtistRef, LibraryTrack, PlaylistRef, TrackRef } from "../model";
import {
  ChannelList,
  PlaylistItemList,
  type PlaylistItemResource,
  PlaylistList,
  PlaylistResource,
  SearchList,
  type SearchResult,
  SubscriptionList,
  type SubscriptionResource,
  TokenResponse,
  UserInfo,
  VideoList,
  type Thumbnails,
} from "./schemas";

/**
 * The YouTube Music library behind the shared music-service interface (T16).
 *
 * There is no official YouTube Music API. The YouTube Data API v3 exposes the
 * same library — playlists, liked videos, subscriptions and the music catalog —
 * through the signed-in user's Google account, and that is what this service
 * uses. It deliberately has no history part: the API reports no listens, so
 * exact history comes from a Takeout file import (T18), and now-playing and
 * native top lists do not exist either.
 *
 * Every call is metered against the project's 10,000-unit daily budget
 * (ARCHITECTURE §6.4), charged by the limiter before the request. YouTube
 * reports an exhausted budget as a 403 rather than a 429, so that answer is
 * translated to `ServiceQuotaExhausted` and a transfer sleeps until the
 * Pacific-midnight reset instead of retrying into a wall.
 *
 * Data retention: YouTube's API terms allow stored API data for 30 days, so
 * this service keeps nothing itself. Running job items carry the metadata a
 * transfer needs, and the match cache keeps only video ids and confidence (its
 * 30-day expiry lives in `db/matchCache.ts`).
 */

const apiBase = "https://www.googleapis.com/youtube/v3";
const authorizeEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const userInfoEndpoint = "https://openidconnect.googleapis.com/v1/userinfo";

const readScope = "https://www.googleapis.com/auth/youtube.readonly";
const writeScope = "https://www.googleapis.com/auth/youtube";

/** The scopes sign-in and library sync ask for (ARCHITECTURE §6.3). */
export const youtubeReadScopes = ["openid", "email", "profile", readScope] as const;

/** The scopes a transfer or restore asks for incrementally. */
export const youtubeWriteScopes = [writeScope] as const;

const scopes = {
  read: youtubeReadScopes,
  write: youtubeWriteScopes,
};

/** The user's liked videos are the `LL` system playlist, not a listed one. */
export const likedVideosPlaylistId = "LL";

/** Category 10 is Music; it keeps search results out of everything else. */
export const youtubeMusicCategoryId = "10";

/** Every list call accepts at most 50 rows per page. */
const maxPageSize = 50;

/**
 * System playlists `mine=true` can surface. `LL` is read as liked tracks and
 * `WL` (watch later) is not a library a user would transfer, so neither is
 * offered as a playlist source.
 */
const systemPlaylistIds = new Set([likedVideosPlaylistId, "WL"]);

/** The Topic channel convention for auto-generated artist channels. */
const topicSuffix = /\s*[-–—]\s*topic$/i;

const namedEntities = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["nbsp", " "],
  ["quot", '"'],
]);

/**
 * The Data API HTML-escapes every text field. Decoding here means a title
 * compares as "Rock & Roll" rather than "Rock &amp; Roll" when it is matched
 * against another service, and displays the same way everywhere.
 */
export const decodeHtmlEntities = (value: string): string =>
  value.replaceAll(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, code: string) => {
    const lower = code.toLowerCase();
    const numeric = /^#(?:x([0-9a-f]+)|([0-9]+))$/.exec(lower);
    const point =
      numeric === null
        ? null
        : Number.parseInt(
            numeric[1] ?? numeric[2] ?? "",
            numeric[1] === undefined ? 10 : 16,
          );

    if (point !== null) {
      return Number.isFinite(point) && point >= 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    }

    return namedEntities.get(lower) ?? entity;
  });

/** Whether a channel title says it is an auto-generated artist channel. */
export const isTopicChannel = (channel: string): boolean =>
  topicSuffix.test(channel);

/** The artist a Topic channel belongs to, or the channel name unchanged. */
export const artistNameFromChannel = (channel: string): string =>
  channel.replace(topicSuffix, "").trim();

/**
 * YouTube's ISO 8601 durations ("PT3M33S") as milliseconds.
 *
 * `null` means unknown. A zero duration ("P0D", a live or upcoming stream) is
 * unknown too: scoring it as a known 0 ms would penalise every match against
 * it as if it were a three-second song.
 */
export const parseIsoDurationMs = (
  value: string | null | undefined,
): number | null => {
  if (value === null || value === undefined) return null;

  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value.trim(),
    );

  if (match === null) return null;

  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  const totalMs =
    ((days * 24 + hours) * 60 + minutes) * 60 * 1000 + seconds * 1000;

  return totalMs > 0 ? Math.round(totalMs) : null;
};

const thumbnailUrl = (
  thumbnails: Thumbnails | null | undefined,
): string | null => {
  if (thumbnails === null || thumbnails === undefined) return null;

  return (
    (thumbnails.maxres ??
      thumbnails.standard ??
      thumbnails.high ??
      thumbnails.medium ??
      thumbnails.default)?.url ?? null
  );
};

const watchUrl = (videoId: string): string =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;

const playlistUrl = (playlistId: string): string =>
  `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;

const channelUrl = (channelId: string): string =>
  `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`;

/**
 * A topic category is a Wikipedia URL describing the channel. Any category
 * naming music is the one signal the API offers that a non-Topic channel is a
 * music channel; subscriptions carry no category of their own.
 */
const isMusicCategory = (category: string): boolean =>
  category.toLowerCase().includes("music");

const snippetText = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;

  const decoded = decodeHtmlEntities(value).trim();

  return decoded === "" ? null : decoded;
};

const searchVideoId = (result: SearchResult): string | null =>
  result.id?.videoId ?? null;

/** One playlist, with the fields a transfer source needs. */
const playlistRef = (resource: PlaylistResource): PlaylistRef | null => {
  const name = snippetText(resource.snippet?.title);

  if (name === null) return null;

  const privacy = resource.status?.privacyStatus ?? null;

  return {
    service: "youtube-music",
    id: resource.id,
    name,
    description: snippetText(resource.snippet?.description),
    // Unlisted is not public: a transfer must not silently publish a copy.
    public: privacy === null ? null : privacy === "public",
    // YouTube playlists have no collaborator concept.
    collaborative: false,
    // `mine=true` only returns playlists the signed-in channel owns.
    ownedByUser: true,
    trackCount: resource.contentDetails?.itemCount ?? null,
    imageUrl: thumbnailUrl(resource.snippet?.thumbnails),
    url: playlistUrl(resource.id),
  };
};

/**
 * A playlist row as a track.
 *
 * YouTube has no artist field. The uploader channel goes in the first artist
 * exactly as the API names it, including the " - Topic" suffix: T19's matcher
 * reads that position as the channel and uses the suffix to recognise an
 * auto-generated artist channel, so stripping it here would lose the signal.
 */
const playlistItemTrack = (item: PlaylistItemResource): TrackRef | null => {
  const videoId =
    item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? null;
  const title = snippetText(item.snippet?.title);

  if (videoId === null || videoId === "" || title === null) return null;

  // A removed or private video keeps its row with a placeholder title and no
  // id; it cannot be matched or written anywhere, so it is skipped.
  const lower = title.toLowerCase();

  if (lower === "deleted video" || lower === "private video") return null;

  const channel = snippetText(
    item.snippet?.videoOwnerChannelTitle ?? item.snippet?.channelTitle,
  );
  const channelId = snippetText(
    item.snippet?.videoOwnerChannelId ?? item.snippet?.channelId,
  );

  return {
    service: "youtube-music",
    id: videoId,
    isrc: null,
    title,
    artists: channel === null ? [] : [channel],
    // The channel is YouTube Music's artist id. The ref keeps the same display
    // name as `artists` above (including any " - Topic" suffix) so the stats
    // name join matches exactly; the id and URL are what make it direct.
    artistRefs:
      channelId === null
        ? undefined
        : [
            {
              service: "youtube-music",
              id: channelId,
              name: channel ?? channelId,
              // A playlist item's thumbnails are the video's, not the
              // channel's, so there is no honest artist image here.
              imageUrl: null,
              url: channelUrl(channelId),
            },
          ],
    album: null,
    // playlistItems does not return a duration; the matcher treats it as
    // unknown rather than spending a videos.list call per playlist read.
    durationMs: null,
    imageUrl: thumbnailUrl(item.snippet?.thumbnails),
    url: watchUrl(videoId),
  };
};

/**
 * When the item was added to the playlist. On a playlist item
 * `snippet.publishedAt` is the add time, which is the order a restore needs.
 */
const playlistItemSavedAt = (item: PlaylistItemResource): string | null =>
  item.snippet?.publishedAt ?? null;

const subscriptionChannelId = (
  subscription: SubscriptionResource,
): string | null =>
  subscription.snippet?.resourceId?.channelId ??
  subscription.snippet?.channelId ??
  null;

/** A subscription as an artist, with the Topic suffix removed. */
const subscriptionArtist = (
  subscription: SubscriptionResource,
): ArtistRef | null => {
  const channelId = subscriptionChannelId(subscription);
  const title = snippetText(subscription.snippet?.title);

  if (channelId === null || title === null) return null;

  return {
    service: "youtube-music",
    id: channelId,
    name: artistNameFromChannel(title),
    imageUrl: thumbnailUrl(subscription.snippet?.thumbnails),
    url: channelUrl(channelId),
  };
};

/**
 * The video ids a batch of refs can write. A ref from another service is
 * skipped rather than guessed at: a YouTube write needs a YouTube video id.
 */
const writableVideoIds = (tracks: ReadonlyArray<TrackRef>): string[] =>
  tracks.flatMap((track) =>
    track.service === "youtube-music" && track.id !== "" ? [track.id] : [],
  );

/**
 * YouTube writes are one item per request, so they run strictly in order.
 * A quota failure part-way through leaves the earlier writes in place; the
 * transfer workflow calls this at the `single` grain its capabilities
 * advertise, so a retry after the reset does not repeat a batch.
 */
const writeEach = <A>(
  items: ReadonlyArray<A>,
  write: (item: A) => Effect.Effect<void, ServiceError>,
): Effect.Effect<void, ServiceError> =>
  Effect.forEach(items, write, { concurrency: 1, discard: true });

const apiUrl = (
  path: string,
  params: Readonly<Record<string, string>>,
): string => {
  const url = new URL(`${apiBase}${path}`);

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  return url.toString();
};

const authorizedRequest = (
  accessToken: string,
  url: string,
  init: { readonly method?: "GET" | "POST"; readonly body?: unknown } = {},
): Request => {
  const headers = new Headers({ authorization: `Bearer ${accessToken}` });
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);

  if (body !== undefined) headers.set("content-type", "application/json");

  return new Request(url, {
    method: init.method ?? "GET",
    headers,
    body,
  });
};

const readJson = (
  response: Response,
): Effect.Effect<Schema.Json, ServiceUpstreamError> =>
  Effect.tryPromise({
    // SAFETY: `Response.json()` resolves with `JSON.parse`'s output, which is
    // JSON by construction; a malformed body rejects instead of resolving.
    try: () => response.json<Schema.Json>(),
    catch: (cause) =>
      new ServiceUpstreamError({
        service: "youtube-music",
        status: response.status,
        message: `YouTube returned an unreadable body: ${String(cause)}`,
      }),
  });

/** The bindings and limiter the service needs to reach Google. */
export interface YouTubeBindings extends LimiterSource {
  readonly GOOGLE_CLIENT_ID: string;
  readonly GOOGLE_CLIENT_SECRET: string;
}

export interface YouTubeOptions {
  /** Injected in tests so the quota reset instant is deterministic. */
  readonly now?: () => number;
  /** Injected in tests so a 429 retry does not spend wall time. */
  readonly upstream?: UpstreamOptions;
}

interface CallOptions {
  readonly priority: Priority;
  readonly cost: number;
  readonly scopes?: readonly string[];
}

/**
 * Builds the YouTube Music service for one set of credentials.
 *
 * A factory rather than a module constant because the Google client id and
 * secret are Worker bindings, and the limiter is a Durable Object the service
 * must address by the binding it was given.
 */
export const createYouTubeMusicService = (
  bindings: YouTubeBindings,
  options: YouTubeOptions = {},
): MusicService => {
  const now = options.now ?? Date.now;
  const upstream = Upstream.make(
    { UPSTREAM_LIMITER: bindings.UPSTREAM_LIMITER },
    options.upstream,
  );

  const withUpstream = <A, E>(effect: Effect.Effect<A, E, Upstream>) =>
    effect.pipe(Effect.provideService(Upstream, upstream));

  /**
   * YouTube answers an exhausted daily budget with a 403, not a 429. The
   * limiter's own budget should fail first, but a shared or miscalculated
   * project budget reaches us this way, and a transfer must sleep until the
   * same Pacific-midnight reset rather than retry.
   */
  const mapQuota = (error: ServiceUpstreamError): ServiceError => {
    if (error.status !== 403) return error;

    const text = error.message.toLowerCase();
    const exhausted =
      text.includes("quotaexceeded") ||
      text.includes("dailylimitexceeded") ||
      text.includes("exceeded your quota");

    return exhausted
      ? new ServiceQuotaExhausted({ resetsAtMs: nextPacificMidnightMs(now()) })
      : error;
  };

  const requestJson = <S extends Schema.ConstraintDecoder<unknown>>(
    accessToken: string,
    method: "GET" | "POST",
    url: string,
    body: unknown,
    schema: S,
    call: CallOptions,
  ): Effect.Effect<S["Type"], ServiceError> =>
    withUpstream(
      serviceFetch(
        "youtube-music",
        authorizedRequest(accessToken, url, { method, body }),
        {
          cost: call.cost,
          priority: call.priority,
          scopes:
            call.scopes ?? (method === "GET" ? scopes.read : scopes.write),
          schema,
        },
      ),
    ).pipe(
      Effect.catchTag("ServiceUpstreamError", (error) =>
        Effect.fail(mapQuota(error)),
      ),
    );

  const getJson = <S extends Schema.ConstraintDecoder<unknown>>(
    accessToken: string,
    url: string,
    schema: S,
    call: CallOptions,
  ): Effect.Effect<S["Type"], ServiceError> =>
    requestJson(accessToken, "GET", url, undefined, schema, call);

  /** A write whose body is not needed. */
  const send = (
    accessToken: string,
    url: string,
    body: unknown,
    call: CallOptions,
  ): Effect.Effect<void, ServiceError> =>
    withUpstream(
      serviceRequest(
        "youtube-music",
        authorizedRequest(accessToken, url, { method: "POST", body }),
        {
          cost: call.cost,
          priority: call.priority,
          scopes: call.scopes ?? scopes.write,
        },
      ),
    ).pipe(
      Effect.catchTag("ServiceUpstreamError", (error) =>
        Effect.fail(mapQuota(error)),
      ),
      Effect.asVoid,
    );

  /**
   * A token-endpoint call. Only `invalid_grant` (or OpenID's `invalid_token`)
   * means the user's authorization is gone, so only that becomes
   * `ServiceUnauthorized`. `invalid_client` and `unauthorized_client` are the
   * application's own credentials being rejected, which a reconnect cannot
   * fix; Google reports one as a 401, which is why the call reads its body
   * instead of the HTTP layer short-circuiting it. The limiter's 429 handling
   * still applies.
   *
   * Google's OAuth endpoints spend no YouTube Data API units; the limiter has
   * no zero cost (a non-positive one fails closed as a whole day), so they are
   * charged the smallest unit, which is at most two units a day.
   */
  const tokenRequest = (
    body: URLSearchParams,
  ): Effect.Effect<OAuthTokens, ServiceError> =>
    Effect.gen(function* () {
      const response = yield* withUpstream(
        serviceRequest(
          "youtube-music",
          new Request(tokenEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body,
          }),
          { cost: 1, priority: "interactive", tokenEndpoint: true },
        ),
      );
      const json = yield* readJson(response);
      const token = yield* Schema.decodeUnknownEffect(TokenResponse)(json).pipe(
        Effect.mapError(
          (error) =>
            new ServiceUpstreamError({
              service: "youtube-music",
              status: null,
              message: `Unexpected Google token response: ${error.message}`,
            }),
        ),
      );

      return {
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? null,
        expiresInMs:
          token.expires_in === undefined || token.expires_in === null
            ? null
            : token.expires_in * 1000,
        scopes: (token.scope ?? "").split(" ").filter((scope) => scope !== ""),
      } satisfies OAuthTokens;
    }).pipe(
      Effect.catchTags({
        ServiceUpstreamError: (error) =>
          (error.status === 400 || error.status === 401 || error.status === 403) &&
          !isClientCredentialFailure(error.message) &&
          isAuthorizationRejection(error.message)
            ? Effect.fail(
                new ServiceUnauthorized({
                  service: "youtube-music",
                  message: error.message,
                }),
              )
            : Effect.fail(error),
        ServiceScopeMissing: (error) =>
          Effect.fail(
            new ServiceUnauthorized({
              service: "youtube-music",
              message: `Google rejected the token request: ${error.scopes.join(", ")}`,
            }),
          ),
      }),
    );

  const auth: OAuthProvider = {
    // Google is a confidential client and takes its secret at the token
    // endpoint, but it also supports PKCE, so the code is bound to this flow.
    supportsPkce: true,
    scopes,
    authorizeUrl: ({
      state,
      redirectUri,
      scopes: requested,
      codeChallenge,
      forceConsent,
    }) => {
      const url = new URL(authorizeEndpoint);

      url.searchParams.set("client_id", bindings.GOOGLE_CLIENT_ID);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("scope", requested.join(" "));
      // Without `offline` Google issues no refresh token. Without a consent
      // prompt it only issues one on the very first grant, which is what a new
      // sign-in is; a scope upgrade asks for the dialog again (T11).
      url.searchParams.set("access_type", "offline");
      // An incremental upgrade keeps the scopes the user already granted, so
      // one token covers reading and writing after it.
      url.searchParams.set("include_granted_scopes", "true");

      if (codeChallenge !== undefined) {
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }

      if (forceConsent === true) url.searchParams.set("prompt", "consent");

      return url.toString();
    },
    exchangeCode: ({ code, redirectUri, codeVerifier }) => {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: bindings.GOOGLE_CLIENT_ID,
        client_secret: bindings.GOOGLE_CLIENT_SECRET,
      });

      if (codeVerifier !== undefined) body.set("code_verifier", codeVerifier);

      return tokenRequest(body);
    },
    refresh: ({ refreshToken }) =>
      tokenRequest(
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: bindings.GOOGLE_CLIENT_ID,
          client_secret: bindings.GOOGLE_CLIENT_SECRET,
        }),
      ),
    identity: (accessToken) =>
      getJson(accessToken, userInfoEndpoint, UserInfo, {
        cost: 1,
        priority: "interactive",
      }).pipe(
        Effect.map(
          (info): ServiceIdentity => ({
            externalUserId: info.sub,
            displayName: snippetText(info.name),
            email: info.email ?? null,
            emailVerified: info.verified_email === true,
            avatarUrl: info.picture ?? null,
          }),
        ),
      ),
  };

  /**
   * One page-token-paged list read, mapped page by page. The page token, not
   * a URL, is the state: every YouTube list pages with `pageToken`.
   */
  const pagedRead = <A, B>(
    connection: ServiceConnection,
    path: string,
    params: Readonly<Record<string, string>>,
    schema: Schema.ConstraintDecoder<{
      readonly items?: ReadonlyArray<A>;
      readonly nextPageToken?: string | null;
    }>,
    map: (item: A) => B | null,
    call: CallOptions,
  ): Stream.Stream<ReadonlyArray<B>, ServiceError> =>
    Stream.paginate<string | null, ReadonlyArray<B>, ServiceError>(
      null,
      (pageToken) =>
        Effect.gen(function* () {
          const page = yield* getJson(
            connection.accessToken,
            apiUrl(path, pageToken === null ? params : { ...params, pageToken }),
            schema,
            call,
          );
          const items: B[] = [];

          for (const item of page.items ?? []) {
            const mapped = map(item);

            if (mapped !== null) items.push(mapped);
          }

          const next = page.nextPageToken ?? null;

          return [
            [items],
            next === null || next === pageToken
              ? Option.none()
              : Option.some(next),
          ] as const;
        }),
    );

  /** One playlist's items, in playlist order. */
  const readPlaylistItems = (
    connection: ServiceConnection,
    playlistId: string,
  ): Stream.Stream<ReadonlyArray<LibraryTrack>, ServiceError> =>
    pagedRead(
      connection,
      "/playlistItems",
      {
        part: "snippet,contentDetails",
        playlistId,
        maxResults: String(maxPageSize),
      },
      PlaylistItemList,
      (item) => {
        const track = playlistItemTrack(item);

        return track === null
          ? null
          : { track, addedAt: playlistItemSavedAt(item) };
      },
      { cost: youtubeCost("*.list"), priority: "sync", scopes: [readScope] },
    );

  /**
   * The non-Topic channels on a subscriptions page whose topic categories say
   * they are music. One channels.list per page covers all 50 subscriptions.
   */
  const musicChannelIds = (
    connection: ServiceConnection,
    channelIds: ReadonlyArray<string>,
  ): Effect.Effect<ReadonlySet<string>, ServiceError> =>
    Effect.gen(function* () {
      const page = yield* getJson(
        connection.accessToken,
        apiUrl("/channels", {
          part: "topicDetails",
          id: channelIds.join(","),
          maxResults: String(maxPageSize),
        }),
        ChannelList,
        { cost: youtubeCost("*.list"), priority: "sync", scopes: [readScope] },
      );
      const music = new Set<string>();

      for (const channel of page.items ?? []) {
        const categories = channel.topicDetails?.topicCategories ?? [];

        if (categories.some((category) => isMusicCategory(category))) {
          music.add(channel.id);
        }
      }

      return music;
    });

  const libraryRead: LibraryReader = {
    playlists: (connection) =>
      pagedRead(
        connection,
        "/playlists",
        {
          part: "snippet,contentDetails,status",
          mine: "true",
          maxResults: String(maxPageSize),
        },
        PlaylistList,
        (resource) =>
          systemPlaylistIds.has(resource.id) ? null : playlistRef(resource),
        { cost: youtubeCost("*.list"), priority: "sync", scopes: [readScope] },
      ),
    playlistItems: readPlaylistItems,
    likedTracks: (connection) =>
      readPlaylistItems(connection, likedVideosPlaylistId),
    savedAlbums: () =>
      Stream.fail(
        new ServiceNotSupported({
          service: "youtube-music",
          capability: "savedAlbums",
        }),
      ),
    followedArtists: (connection) =>
      Stream.paginate<string | null, ReadonlyArray<ArtistRef>, ServiceError>(
        null,
        (pageToken) =>
        Effect.gen(function* () {
          const page = yield* getJson(
            connection.accessToken,
            apiUrl(
              "/subscriptions",
              pageToken === null
                ? {
                    part: "snippet",
                    mine: "true",
                    maxResults: String(maxPageSize),
                  }
                : {
                    part: "snippet",
                    mine: "true",
                    maxResults: String(maxPageSize),
                    pageToken,
                  },
            ),
            SubscriptionList,
            {
              cost: youtubeCost("*.list"),
              priority: "sync",
              scopes: [readScope],
            },
          );
          const subscriptions = page.items ?? [];
          const unresolved = subscriptions.flatMap((subscription) => {
            const title = snippetText(subscription.snippet?.title);
            const id = subscriptionChannelId(subscription);

            return title === null || id === null || isTopicChannel(title)
              ? []
              : [id];
          });
          const music =
            unresolved.length === 0
              ? new Set<string>()
              : yield* musicChannelIds(connection, unresolved);
          const artists: ArtistRef[] = [];

          for (const subscription of subscriptions) {
            const ref = subscriptionArtist(subscription);
            const title = snippetText(subscription.snippet?.title);

            if (ref === null || title === null) continue;

            // Topic channels are artists by construction; any other channel
            // has to be flagged as music, or it is a YouTuber the user follows
            // rather than a musician.
            if (isTopicChannel(title) || music.has(ref.id)) artists.push(ref);
          }

          const next = page.nextPageToken ?? null;

          return [
            [artists],
            next === null || next === pageToken
              ? Option.none()
              : Option.some(next),
          ] as const;
        }),
      ),
  };

  /** Reads the durations of up to one page of videos (1 unit). */
  const videoDurations = (
    connection: ServiceConnection,
    videoIds: ReadonlyArray<string>,
  ): Effect.Effect<ReadonlyMap<string, number | null>, ServiceError> =>
    getJson(
      connection.accessToken,
      apiUrl("/videos", {
        part: "contentDetails",
        id: videoIds.join(","),
        maxResults: String(maxPageSize),
      }),
      VideoList,
      { cost: youtubeCost("*.list"), priority: "bulk", scopes: [readScope] },
    ).pipe(
      Effect.map((page) => {
        const durations = new Map<string, number | null>();

        for (const video of page.items ?? []) {
          durations.set(
            video.id,
            parseIsoDurationMs(video.contentDetails?.duration ?? null),
          );
        }

        return durations;
      }),
    );

  /**
   * One catalog search page. YouTube search only returns snippets, so the
   * durations the matcher scores with come from a second, cheap videos.list
   * call over the same ids.
   */
  const searchTracks = (
    connection: ServiceConnection,
    text: string,
    limit: number,
  ): Effect.Effect<ReadonlyArray<TrackRef>, ServiceError> =>
    Effect.gen(function* () {
      const page = yield* getJson(
        connection.accessToken,
        apiUrl("/search", {
          part: "snippet",
          type: "video",
          videoCategoryId: youtubeMusicCategoryId,
          maxResults: String(limit),
          q: text,
        }),
        SearchList,
        { cost: youtubeCost("search.list"), priority: "bulk", scopes: [readScope] },
      );
      const hits = (page.items ?? []).flatMap((result) => {
        const videoId = searchVideoId(result);
        const title = snippetText(result.snippet?.title);

        if (videoId === null || videoId === "" || title === null) return [];

        return [
          {
            videoId,
            title,
            channel: snippetText(result.snippet?.channelTitle),
            thumbnails: result.snippet?.thumbnails ?? null,
          },
        ];
      });

      if (hits.length === 0) return [];

      const durations = yield* videoDurations(
        connection,
        hits.map((hit) => hit.videoId),
      );

      return hits.map(
        (hit): TrackRef => ({
          service: "youtube-music",
          id: hit.videoId,
          isrc: null,
          title: hit.title,
          artists: hit.channel === null ? [] : [hit.channel],
          album: null,
          durationMs: durations.get(hit.videoId) ?? null,
          imageUrl: thumbnailUrl(hit.thumbnails),
          url: watchUrl(hit.videoId),
        }),
      );
    });

  const libraryWrite: LibraryWriter = {
    createPlaylist: (connection, playlist: NewPlaylist) =>
      Effect.gen(function* () {
        const created = yield* requestJson(
          connection.accessToken,
          "POST",
          apiUrl("/playlists", { part: "snippet,status" }),
          {
            snippet: {
              title: playlist.name,
              description: playlist.description ?? "",
            },
            status: {
              privacyStatus: playlist.public === true ? "public" : "private",
            },
          },
          // The insert response is a single playlist resource, not a page.
          PlaylistResource,
          {
            cost: youtubeCost("playlists.insert"),
            priority: "bulk",
            scopes: [writeScope],
          },
        );
        const ref = playlistRef(created);

        // The insert response always carries the name; a response without one
        // still created the playlist, so fall back to what was asked for.
        return (
          ref ?? {
            service: "youtube-music",
            id: created.id,
            name: playlist.name,
            description: playlist.description ?? null,
            public: playlist.public === true,
            collaborative: false,
            ownedByUser: true,
            trackCount: 0,
            imageUrl: null,
            url: playlistUrl(created.id),
          }
        );
      }),
    addToPlaylist: (connection, playlistId, tracks) =>
      writeEach(writableVideoIds(tracks), (videoId) =>
        send(
          connection.accessToken,
          apiUrl("/playlistItems", { part: "snippet" }),
          {
            snippet: {
              playlistId,
              resourceId: { kind: "youtube#video", videoId },
            },
          },
          {
            cost: youtubeCost("playlistItems.insert"),
            priority: "bulk",
            scopes: [writeScope],
          },
        ),
      ),
    likeTracks: (connection, tracks) =>
      writeEach(writableVideoIds(tracks), (videoId) =>
        send(
          connection.accessToken,
          apiUrl("/videos/rate", { id: videoId, rating: "like" }),
          undefined,
          {
            cost: youtubeCost("videos.rate"),
            priority: "bulk",
            scopes: [writeScope],
          },
        ),
      ),
    // YouTube has no saved-album library at all. The capability table says so,
    // and a caller that ignores it gets the declared failure rather than a
    // silent success that lost the albums.
    saveAlbums: () =>
      Effect.fail(
        new ServiceNotSupported({
          service: "youtube-music",
          capability: "savedAlbums",
        }),
      ),
    followArtists: (connection, artists) =>
      writeEach(
        artists.filter(
          (artist) => artist.service === "youtube-music" && artist.id !== "",
        ),
        (artist) =>
          send(
            connection.accessToken,
            apiUrl("/subscriptions", { part: "snippet" }),
            {
              snippet: {
                resourceId: {
                  kind: "youtube#channel",
                  channelId: artist.id,
                },
              },
            },
            {
              cost: youtubeCost("subscriptions.insert"),
              priority: "bulk",
              scopes: [writeScope],
            },
          ),
      ),
  };

  const catalog: Catalog = {
    // YouTube metadata has no ISRC; the matcher falls back to title search.
    supportsIsrc: false,
    byIsrc: () => Effect.succeed(Option.none<TrackRef>()),
    search: (connection, query: CatalogQuery) => {
      const text = query.text.trim();

      if (text === "") return Stream.empty;

      // search.list accepts 0 to 50 and defaults to 5, which is too few to
      // rank; the matcher asks for 10.
      const limit = Math.min(Math.max(query.limit ?? 5, 1), maxPageSize);

      return Stream.fromEffect(searchTracks(connection, text, limit));
    },
    artistSearch: (connection, name) => {
      const text = name.trim();

      if (text === "") return Effect.succeed(Option.none<ArtistRef>());

      return getJson(
        connection.accessToken,
        apiUrl("/search", {
          part: "snippet",
          type: "channel",
          maxResults: "5",
          q: text,
        }),
        SearchList,
        {
          cost: youtubeCost("search.list"),
          priority: "bulk",
          scopes: [readScope],
        },
      ).pipe(
        Effect.map((page) => {
          const wanted = normalise(text);
          const found = (page.items ?? []).flatMap((result) => {
            const id = result.id?.channelId ?? null;
            const title = snippetText(result.snippet?.title);

            if (id === null || id === "" || title === null) return [];
            if (normalise(title) !== wanted) return [];

            const artist: ArtistRef = {
              service: "youtube-music",
              id,
              name: title,
              imageUrl: thumbnailUrl(result.snippet?.thumbnails),
              url: `https://www.youtube.com/channel/${id}`,
            };

            return [artist];
          });

          return Option.fromNullishOr(found[0]);
        }),
      );
    },
  };

  return defineMusicService({
    id: "youtube-music",
    auth,
    history: Option.none(),
    backfill: Option.none(),
    nowPlaying: Option.none(),
    top: Option.none(),
    libraryRead: Option.some(libraryRead),
    libraryWrite: Option.some(libraryWrite),
    catalog: Option.some(catalog),
  });
};
