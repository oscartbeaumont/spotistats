import { Effect, Option, Schedule, Schema } from "effect";
import { untrack } from "solid-js";

import { errorMessage } from "~/lib/errors";

import { authStore, setAuthStore } from "./storage";

/**
 * Browser-side typed client for the Spotify Web API.
 *
 * Every call is an `Effect`. Responses are validated with Effect Schema,
 * failures are declared tagged errors, and transient failures retry with a
 * backoff schedule. `runSpotify` turns an effect into the promise the UI
 * boundary awaits.
 */

export const spotifyClientId = import.meta.env.VITE_SPOTIFY_CLIENT_ID;

export const spotifyScopes = [
  "user-library-read",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-top-read",
  "user-read-email",
  "user-read-recently-played",
  "user-read-currently-playing",
];

export class SpotifyUnauthenticatedError extends Schema.TaggedError<SpotifyUnauthenticatedError, { readonly brand: unique symbol }>()(
  "SpotifyUnauthenticatedError",
  { message: Schema.String },
) {
  constructor() {
    super({ message: "Spotistats: 401 Unauthorized" });
  }
}

export class SpotifyApiError extends Schema.TaggedError<SpotifyApiError, { readonly brand: unique symbol }>()(
  "SpotifyApiError",
  {
    status: Schema.Finite,
    body: Schema.Json,
    // Only a 429 carries Spotify's `Retry-After`, in milliseconds.
    retryAfterMs: Schema.optional(Schema.NullOr(Schema.Finite)),
    message: Schema.String,
  },
) {
  constructor(
    readonly status: number,
    readonly body: Schema.Json,
    readonly retryAfterMs: number | null = null,
  ) {
    super({ status, body, retryAfterMs, message: `Spotistats: ${status}` });
  }
}

/**
 * A successful response whose body the app cannot use.
 *
 * This is not an HTTP failure, so it must not reuse `SpotifyApiError` and its
 * status: a decode failure used to travel as `SpotifyApiError(200)`, which read
 * as "Spotify answered 200" in error tracking and named no endpoint.
 */
export class SpotifyResponseError extends Schema.TaggedError<SpotifyResponseError, { readonly brand: unique symbol }>()(
  "SpotifyResponseError",
  { endpoint: Schema.String, detail: Schema.String, message: Schema.String },
) {
  constructor(readonly endpoint: string, readonly detail: string) {
    super({
      endpoint,
      detail,
      message: `Spotistats: unexpected response from ${endpoint}`,
    });
  }
}

/**
 * A request that never produced a response.
 *
 * `fetch` rejects with a `TypeError` when the connection dropped, DNS failed
 * or an extension blocked the request, which is also what the browser says
 * when a preflight is refused. Spotify never answered, so there is no status
 * to report. The endpoint names what failed, and the detail keeps the wording
 * apart: only the ones `networkFailure` knows mean the connection is at
 * fault, while the rest name a request the app built badly.
 */
export class SpotifyRequestError extends Schema.TaggedError<SpotifyRequestError, { readonly brand: unique symbol }>()(
  "SpotifyRequestError",
  {
    endpoint: Schema.String,
    detail: Schema.String,
    cause: Schema.Unknown,
    message: Schema.String,
  },
) {
  constructor(readonly endpoint: string, readonly cause: unknown) {
    super({
      endpoint,
      detail: errorMessage(cause),
      cause,
      message: `Spotistats: could not reach Spotify at ${endpoint}`,
    });
  }
}

/** What the page says when the browser could not reach Spotify. */
export const unreachableMessage =
  "Could not reach Spotify. Check your connection and try again.";

/** What the page says when Spotify is limiting this account's requests. */
const rateLimitedMessage =
  "Spotify is rate limiting this account. Wait a moment, then try again.";

/** Whether Spotify refused the request with a rate limit. */
export const isRateLimitedError = (
  error: unknown,
): error is SpotifyApiError =>
  error instanceof SpotifyApiError && error.status === 429;

/**
 * The browsers' wording for a request that never reached the server.
 *
 * Chrome and Edge say "Failed to fetch", Safari "Load failed", and Firefox
 * "NetworkError when attempting to fetch resource." The rest of the request
 * can throw a `TypeError` of its own — a malformed stored token, an over-long
 * URL — and that one is the app's bug, so it must not be mistaken for a
 * connection the app cannot fix.
 */
const networkFailure = /failed to fetch|load failed|networkerror|network error/i;

/**
 * Whether Spotify could not be reached at all.
 *
 * A dropped connection, failed DNS, a VPN and an extension that blocks the
 * request all reject `fetch` the same way, and none of them is the app's to
 * fix. The page offers a retry, and error tracking records the volume as an
 * event rather than filing an issue nobody can close.
 */
export function isUnreachableError(
  error: unknown,
): error is SpotifyRequestError {
  return (
    error instanceof SpotifyRequestError && networkFailure.test(error.detail)
  );
}

/**
 * The page's wording for a failed Spotify request.
 *
 * A rate limit and an unreachable Spotify are conditions to wait out, so they
 * get copy a reader can act on. Every other failure keeps the error's own
 * message, which names what actually went wrong.
 */
export function spotifyFailureMessage(error: unknown): string {
  if (isRateLimitedError(error)) return rateLimitedMessage;

  return isUnreachableError(error) ? unreachableMessage : errorMessage(error);
}

export type SpotifyError =
  | SpotifyUnauthenticatedError
  | SpotifyApiError
  | SpotifyResponseError
  | SpotifyRequestError;

const Image = Schema.Struct({ url: Schema.String });

const Named = Schema.Struct({ name: Schema.String });

export const SpotifyProfile = Schema.Struct({
  id: Schema.String,
  display_name: Schema.NullOr(Schema.String),
  // Spotify returns `null` for an account with no email, so this cannot be a
  // plain optional string: `Schema.optional` only accepts absent or undefined.
  email: Schema.optional(Schema.NullOr(Schema.String)),
  uri: Schema.String,
  external_urls: Schema.Struct({ spotify: Schema.String }),
  followers: Schema.Struct({ total: Schema.Finite }),
  // Spotify returns `null` rather than an empty array for some accounts.
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
});

export const SpotifyItem = Schema.Struct({
  name: Schema.String,
  type: Schema.optional(Schema.String),
  uri: Schema.String,
  external_urls: Schema.Struct({ spotify: Schema.String }),
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
  artists: Schema.optional(Schema.Array(Named)),
  album: Schema.optional(
    Schema.Struct({ images: Schema.optional(Schema.NullOr(Schema.Array(Image))) }),
  ),
});

export type SpotifyItem = typeof SpotifyItem.Type;

export const CurrentlyPlaying = Schema.Struct({
  is_playing: Schema.Boolean,
  currently_playing_type: Schema.String,
  item: Schema.NullOr(SpotifyItem),
  progress_ms: Schema.NullOr(Schema.Finite),
});

export type CurrentlyPlaying = typeof CurrentlyPlaying.Type;

export const Playlist = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  public: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collaborative: Schema.optional(Schema.NullOr(Schema.Boolean)),
  owner: Schema.optional(
    Schema.Struct({ display_name: Schema.NullOr(Schema.String) }),
  ),
  images: Schema.optional(Schema.NullOr(Schema.Array(Image))),
});

export type Playlist = typeof Playlist.Type;

const page = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item),
    next: Schema.NullOr(Schema.String),
    total: Schema.Finite,
    limit: Schema.Finite,
    offset: Schema.Finite,
  });

const Track = Schema.Struct({
  // Local files have no Spotify id.
  id: Schema.NullOr(Schema.String),
  is_local: Schema.optional(Schema.Boolean),
  name: Schema.String,
  album: Schema.Struct({ name: Schema.String, release_date: Schema.String }),
  artists: Schema.Array(Schema.Struct({ id: Schema.NullOr(Schema.String), name: Schema.String })),
  duration_ms: Schema.Finite,
  popularity: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type PlaylistTrackItem = typeof Track.Type;

export const PlaylistTrack = Schema.Struct({
  added_by: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  added_at: Schema.NullOr(Schema.String),
  is_local: Schema.optional(Schema.Boolean),
  // Spotify's playlist-items endpoint returns `item`; `track` is the
  // deprecated alias the older endpoint still returns.
  item: Schema.optional(Schema.NullOr(Schema.Json)),
  track: Schema.optional(Schema.NullOr(Schema.Json)),
});

export type PlaylistTrack = typeof PlaylistTrack.Type;

const decodePlaylistTrack = (value: Schema.Json | undefined): PlaylistTrackItem | null =>
  value === null || value === undefined
    ? null
    : Option.getOrNull(Schema.decodeUnknownOption(Track)(value));

/**
 * The track on a playlist entry, or `null` for a podcast episode, a local file
 * that cannot be read, or a removed entry. Decoding each entry on its own keeps
 * one unsupported item from failing the whole page.
 */
export function playlistTrack(entry: PlaylistTrack): PlaylistTrackItem | null {
  if (entry.is_local === true) return null;

  const track =
    decodePlaylistTrack(entry.item) ?? decodePlaylistTrack(entry.track);

  return track && track.is_local !== true ? track : null;
}

export type SpotifyPage<T> = {
  items: readonly T[];
  next: string | null;
  total: number;
  limit: number;
  offset: number;
};

/**
 * A page the favourites list can append, with where the next page starts.
 *
 * `nextOffset` is Spotify's item numbering, not the number of rows kept. When
 * an entry is skipped, counting the kept rows would re-request it on the next
 * page and shift every later offset.
 */
export type SpotifyListing<T> = {
  items: readonly T[];
  next: string | null;
  nextOffset: number;
};

const AudioFeatures = Schema.Struct({
  danceability: Schema.Finite,
  energy: Schema.Finite,
  speechiness: Schema.Finite,
  acousticness: Schema.Finite,
  instrumentalness: Schema.Finite,
  liveness: Schema.Finite,
  valence: Schema.Finite,
  tempo: Schema.Finite,
  key: Schema.Finite,
  loudness: Schema.Finite,
  mode: Schema.Finite,
  time_signature: Schema.Finite,
});

export type AudioFeatures = typeof AudioFeatures.Type;

const Artist = Schema.Struct({
  id: Schema.String,
  genres: Schema.Array(Schema.String),
});

export type SpotifyArtist = typeof Artist.Type;

const retryable = (status: number) => [500, 502, 503].includes(status);

/**
 * The parsed JSON body.
 *
 * SAFETY: `Response.json()` resolves with `JSON.parse`'s output, which is JSON
 * by construction; a malformed body rejects instead of resolving.
 */
const jsonBody = (response: Response): Promise<Schema.Json> =>
  response.json<Schema.Json>();

/** Longest wait this app will park a request for before failing to the page. */
const maxRetryDelayMs = 5_000;

/**
 * How long Spotify asked us to wait, in milliseconds.
 *
 * `Retry-After` is either a number of seconds or an HTTP date.
 */
const retryAfter = (response: Response): number | null => {
  const header = response.headers.get("Retry-After");

  if (!header) return null;
  const seconds = Number(header);

  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(header);

  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
};

/**
 * Backoff for transient failures.
 *
 * A 429 says when Spotify will accept requests again. Retrying on our own
 * schedule ignored that and spent both retries inside the same limit window,
 * so the request failed anyway. Honour the header instead.
 */
const retrySchedule = Schedule.exponential("500 millis").pipe(
  Schedule.modifyDelay(({ input, duration }) =>
    Effect.succeed(
      input instanceof SpotifyApiError && input.retryAfterMs !== null
        ? Math.min(input.retryAfterMs, maxRetryDelayMs)
        : duration,
    ),
  ),
);

/** Whether a failed request is transient, and worth a second attempt. */
const retryableError = (error: SpotifyError): boolean => {
  if (error instanceof SpotifyRequestError) return true;

  if (!(error instanceof SpotifyApiError)) return false;

  if (retryable(error.status)) return true;

  // A rate limit that asks for longer than the cap is shown to the page, which
  // offers a retry, rather than parking the request on it.
  return (
    error.status === 429 &&
    (error.retryAfterMs === null || error.retryAfterMs <= maxRetryDelayMs)
  );
};

/**
 * The Spotify endpoint a URL hits, with ids masked.
 *
 * It labels a shape failure without leaking a track, album or playlist id into
 * the message or into error grouping.
 */
const endpointOf = (url: string): string => {
  try {
    return new URL(url, "https://api.spotify.com").pathname.replaceAll(
      /\/[0-9A-Za-z]{22}(?=\/|$)/g,
      "/:id",
    );
  } catch {
    return "Spotify";
  }
};

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: Schema.Json,
  url: string,
): Effect.Effect<S["Type"], SpotifyResponseError> =>
  // The value is network JSON, so the static type carries nothing about the
  // generic schema's Encoded type; the unknown decoder is the honest one here.
  // oxlint-disable-next-line effecttsgo/prefer-typed-schema-decoder -- input is dynamic JSON, not the schema's Encoded type
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      (error) => new SpotifyResponseError(endpointOf(url), String(error)),
    ),
  );

const request = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  url: string,
  options?: { method: "POST" | "PUT"; body: unknown },
): Effect.Effect<S["Type"], SpotifyError> =>
  Effect.gen(function* () {
    const store = untrack(() => authStore());

    if (store.status !== "authenticated") {
      return yield* new SpotifyUnauthenticatedError();
    }

    const response = yield* Effect.tryPromise({
      try: () => {
        const headers = new Headers({
          Authorization: store.accessToken,
        });

        if (options) headers.set("Content-Type", "application/json");

        return fetch(url, {
          method: options?.method,
          body: options ? JSON.stringify(options.body) : undefined,
          cache: "no-store",
          headers,
        });
      },
      catch: (cause) => new SpotifyRequestError(endpointOf(url), cause),
    });

    if (response.status === 401) {
      // An in-flight request can outlive logout/login. Only clear the session
      // that supplied this request's rejected token, not a newer session.
      setAuthStore((current) =>
        current.status === "authenticated" && current.accessToken === store.accessToken
          ? { status: "empty" }
          : current,
      );

      return yield* new SpotifyUnauthenticatedError();
    }

    if (response.status === 204) return yield* decode(schema, null, url);

    if (!response.ok) {
      const body = yield* Effect.tryPromise({
        try: () => jsonBody(response),
        catch: (cause) =>
          new SpotifyApiError(response.status, {
            status: response.status,
            detail: String(cause),
          }),
      }).pipe(Effect.catchTag("SpotifyApiError", (error) => Effect.succeed(error.body)));

      return yield* new SpotifyApiError(
        response.status,
        body,
        response.status === 429 ? retryAfter(response) : null,
      );
    }

    const json = yield* Effect.tryPromise({
      try: () => jsonBody(response),
      catch: (cause) =>
        new SpotifyApiError(response.status, {
          error: "Spotify response body could not be read",
          detail: String(cause),
        }),
    });

    return yield* decode(schema, json, url);
  }).pipe(
    Effect.retry({
      schedule: retrySchedule,
      times: 2,
      // A mutation is not safe to resend.
      while: (error) => !options && retryableError(error),
    }),
  );

/** Runs a Spotify effect as the promise a Solid boundary awaits. */
export const runSpotify = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);

export const getProfile = () =>
  request(SpotifyProfile, "https://api.spotify.com/v1/me");

/** Every saved-albums entry, whether or not its album can be rendered. */
const savedAlbumPage = Schema.Struct({
  items: Schema.Array(Schema.Json),
  next: Schema.NullOr(Schema.String),
  total: Schema.Finite,
  limit: Schema.Finite,
  offset: Schema.Finite,
});

/**
 * The album on a saved-albums entry, or `undefined` when the entry has none.
 *
 * Spotify returns saved entries with no album, for example one pulled from the
 * catalog or unavailable in the user's market. Such an entry cannot be shown,
 * but it also must not fail the whole page, so each entry is decoded on its own.
 */
const SavedAlbumEntry = Schema.Struct({ album: SpotifyItem });

const savedAlbum = (entry: Schema.Json): SpotifyItem | undefined =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(SavedAlbumEntry)(entry).pipe(
      Option.map((value) => value.album),
    ),
  );

export const getTopTracksPage = (range: "long" | "medium" | "short", offset = 0) =>
  request(
    page(SpotifyItem),
    `https://api.spotify.com/v1/me/top/tracks?limit=50&offset=${offset}&time_range=${range}_term`,
  ).pipe(
    Effect.map(
      (data): SpotifyListing<SpotifyItem> => ({
        items: data.items,
        next: data.next,
        nextOffset: data.offset + data.items.length,
      }),
    ),
  );

export const getSavedAlbumsPage = (offset = 0) =>
  request(
    savedAlbumPage,
    `https://api.spotify.com/v1/me/albums?limit=50&offset=${offset}`,
  ).pipe(
    Effect.map(
      (data): SpotifyListing<SpotifyItem> => ({
        items: data.items.flatMap((entry) => {
          const album = savedAlbum(entry);

          return album ? [album] : [];
        }),
        next: data.next,
        // Spotify's numbering, not the kept rows: a skipped album must not
        // shift the offset every later page is requested at.
        nextOffset: data.offset + data.items.length,
      }),
    ),
  );

const playlistPage = Schema.Struct({
  items: Schema.Array(Playlist),
  next: Schema.NullOr(Schema.String),
});

export const getPlaylists = () =>
  Effect.gen(function* () {
    let url: string | null = "https://api.spotify.com/v1/me/playlists?limit=50";
    const value: Playlist[] = [];

    while (url) {
      const data: { readonly items: ReadonlyArray<Playlist>; readonly next: string | null } =
        yield* request(playlistPage, url);

      value.push(...data.items);
      url = data.next;
    }

    return [{ name: "Liked Songs", public: true, images: [] }, ...value];
  });

export const getCurrentlyPlaying = () =>
  request(Schema.NullOr(CurrentlyPlaying), "https://api.spotify.com/v1/me/player/currently-playing");

export const getLikedTracksPage = (offset = 0) =>
  request(page(PlaylistTrack), `https://api.spotify.com/v1/me/tracks?limit=50&offset=${offset}`);

export const getPlaylistTracksPage = (playlistId: string, offset = 0) =>
  request(
    page(PlaylistTrack),
    // The newer `/items` endpoint only serves playlists the user owns or
    // collaborates on, while the export covers every followed playlist too.
    // The deprecated alias still reads those, and 50 is the documented maximum.
    `https://api.spotify.com/v1/playlists/${playlistId}/tracks?limit=50&offset=${offset}`,
  );

/** Only the synthetic library entry has no playlist ID. */
export const isLikedSongs = (playlist: Playlist) =>
  playlist.id === undefined && playlist.name === "Liked Songs";

export const getExportTracksPage = (playlist: Playlist, offset = 0) =>
  isLikedSongs(playlist)
    ? getLikedTracksPage(offset)
    : getPlaylistTracksPage(playlist.id ?? "", offset);

export const getAudioFeatures = (ids: string) =>
  ids
    ? request(
        // Spotify returns `null` entries for tracks without audio features, and
        // the entries stay positionally aligned with the requested ids.
        Schema.Struct({ audio_features: Schema.Array(Schema.NullOr(AudioFeatures)) }),
        `https://api.spotify.com/v1/audio-features?ids=${ids}`,
      ).pipe(Effect.map((data) => data.audio_features))
    : Effect.succeed<ReadonlyArray<AudioFeatures | null>>([]);

export const getArtists = (ids: string) =>
  ids
    ? request(
        // Invalid ids come back as `null`; drop them so callers see only artists.
        Schema.Struct({ artists: Schema.Array(Schema.NullOr(Artist)) }),
        `https://api.spotify.com/v1/artists?ids=${ids}`,
      ).pipe(
        Effect.map((data) =>
          data.artists.filter((artist): artist is SpotifyArtist => artist !== null),
        ),
      )
    : Effect.succeed<ReadonlyArray<SpotifyArtist>>([]);

export const CatalogTrack = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  artists: Schema.Array(Schema.Struct({ id: Schema.NullOr(Schema.String), name: Schema.String })),
  album: Schema.Struct({ images: Schema.Array(Image) }),
  external_urls: Schema.Struct({ spotify: Schema.String }),
  is_local: Schema.optional(Schema.Boolean),
  is_playable: Schema.optional(Schema.Boolean),
  restrictions: Schema.optional(Schema.Struct({ reason: Schema.String })),
  linked_from: Schema.optional(Schema.Struct({ id: Schema.String })),
});

export type CatalogTrack = typeof CatalogTrack.Type;

export const getRecommendations = (seeds: readonly string[], attributes: Readonly<Record<string, number>>) =>
  request(
    Schema.Struct({ tracks: Schema.Array(CatalogTrack) }),
    `https://api.spotify.com/v1/recommendations?${new URLSearchParams({
      seed_tracks: seeds.slice(0, 5).join(","), limit: "100",
      ...Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)])),
    })}`,
  );

export const getDiscoveryTopTracks = () =>
  request(page(CatalogTrack), "https://api.spotify.com/v1/me/top/tracks?limit=50&time_range=medium_term");

export const getCatalogTracks = (ids: readonly string[]) =>
  request(Schema.Struct({ tracks: Schema.Array(Schema.NullOr(CatalogTrack)) }),
    `https://api.spotify.com/v1/tracks?${new URLSearchParams({ ids: ids.join(",") })}`);

export const getSavedTrackFlags = (ids: readonly string[]) =>
  request(Schema.Array(Schema.Boolean), `https://api.spotify.com/v1/me/tracks/contains?${new URLSearchParams({ ids: ids.join(",") })}`);

export const CreatedPlaylist = Schema.Struct({ id: Schema.String, external_urls: Schema.Struct({ spotify: Schema.String }) });

export type CreatedPlaylist = typeof CreatedPlaylist.Type;

export const createPrivatePlaylist = (name: string) =>
  request(CreatedPlaylist, "https://api.spotify.com/v1/me/playlists", {
    method: "POST", body: { name, public: false, collaborative: false, description: "Selected with Spotistats. Music supplied by Spotify." },
  });

/** Replace only the new playlist we just created, so an explicit retry cannot append duplicates. */
export const setDiscoveryPlaylistTracks = (id: string, trackIds: readonly string[]) =>
  request(Schema.Struct({ snapshot_id: Schema.String }), `https://api.spotify.com/v1/playlists/${encodeURIComponent(id)}/items`, {
    method: "PUT", body: { uris: trackIds.map((trackId) => `spotify:track:${trackId}`) },
  });
