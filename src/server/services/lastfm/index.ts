import { Effect, Option, Stream } from "effect";

import { defineMusicService } from "../capabilities";
import { ServiceNotSupported, type ServiceError } from "../errors";
import type {
  HistoryPage,
  LibraryReader,
  LibraryWriter,
  MusicService,
  OAuthProvider,
  Page,
  TopPage,
  TopQuery,
} from "../MusicService";
import type {
  AlbumRef,
  ArtistRef,
  LibraryTrack,
  PlaylistRef,
  TrackRef,
} from "../model";
import { historyPageSize, lastfmClient, type LastfmConfig } from "./client";

/**
 * Last.fm: sign-in, full scrobble backfill, incremental history, now playing,
 * native top lists and loved tracks (ARCHITECTURE §6, §7.4).
 *
 * Last.fm has no OAuth scopes and no PKCE: the web auth handshake returns a
 * token in the callback URL, which `auth.getSession` trades for a session key
 * that never expires. The session key is the access token every call carries,
 * and the shared secret signs the calls that use it.
 */

const service = "lastfm" as const;

/** Last.fm's web auth page. The callback URL must be registered with the app. */
export const authorizeRoot = "https://www.last.fm/api/auth/";

/**
 * Binds the flow's single-use state to the callback.
 *
 * Last.fm appends `token` to whatever `cb` it is given, preserving an
 * existing query string, so the state travels there rather than being echoed
 * by the provider.
 */
export const callbackUrl = (redirectUri: string, state: string): string =>
  `${redirectUri}?state=${encodeURIComponent(state)}`;

const empty = <A>(): Stream.Stream<Page<A>, ServiceError> => Stream.empty;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const notSupported = (capability: string) =>
  Effect.fail(new ServiceNotSupported({ service, capability }));

export const lastfmService = (config: LastfmConfig): MusicService => {
  const client = lastfmClient(config);

  const auth: OAuthProvider = {
    // Last.fm's web auth has no PKCE; the state row plus the signed exchange
    // is the protection.
    supportsPkce: false,
    /*
     * Last.fm has no scopes, so these are Spotistats' own access levels. The
     * read level is recorded at sign-in and the write level when the UI first
     * needs to love a track, which is the same incremental-consent shape the
     * other services use.
     */
    scopes: { read: ["read"], write: ["write"] },
    authorizeUrl: ({ state, redirectUri }) => {
      const params = new URLSearchParams({
        api_key: config.apiKey,
        cb: callbackUrl(redirectUri, state),
      });

      return `${authorizeRoot}?${params.toString()}`;
    },
    exchangeCode: ({ code }) =>
      client.session(code).pipe(
        Effect.map((session) => ({
          // The session key never expires and cannot be refreshed, so it is
          // both the access token and the value kept for a re-link.
          accessToken: session.key,
          refreshToken: session.key,
          expiresInMs: null,
          scopes: [] as const,
        })),
      ),
    refresh: ({ refreshToken }) =>
      Effect.succeed({
        accessToken: refreshToken,
        refreshToken,
        expiresInMs: null,
        scopes: [] as const,
      }),
    identity: (accessToken) => client.userInfo(accessToken),
  };

  return defineMusicService({
    id: service,
    auth,
    history: Option.some({
      precision: "exact",
      /**
       * Plays after the cursor, newest page first.
       *
       * The cursor is a scrobble timestamp in seconds; Last.fm's `from`
       * includes that second, and the UserStore's `sourcePlayId` makes the
       * overlap idempotent. Paging stops at the last page Last.fm reports, so
       * a page that is entirely now-playing cannot loop forever.
       */
      fetchSince: (connection, cursor) => {
        const from = cursor === null ? null : Number(cursor);
        const startFrom =
          from !== null && Number.isFinite(from) && from >= 0 ? from : null;

        interface State {
          readonly page: number;
          readonly newest: number | null;
          readonly done: boolean;
        }

        return Stream.unfold<State, HistoryPage, ServiceError, never>(
          { page: 1, newest: null, done: false },
          (state) => {
            if (state.done) return Effect.undefined;

            return client
              .recent(connection, {
                page: state.page,
                from: startFrom ?? undefined,
              })
              .pipe(
                Effect.map((page) => {
                  // Pages are newest first, so the sync cursor is the newest
                  // scrobble across every page read, never the page's own.
                  const newest =
                    page.newestUts === null
                      ? state.newest
                      : state.newest === null
                        ? page.newestUts
                        : Math.max(state.newest, page.newestUts);
                  const exhausted =
                    page.totalPages === 0 ||
                    state.page >= page.totalPages ||
                    page.plays.length === 0;

                  return [
                    {
                      plays: page.plays,
                      nextCursor: newest === null ? null : String(newest),
                    },
                    { page: state.page + 1, newest, done: exhausted },
                  ] as const;
                }),
              );
          },
        );
      },
    }),
    /**
     * Oldest page first.
     *
     * Last.fm's page 1 is the newest scrobbles, so a backfill starts at the
     * last page and counts down; page 1 is read once more at the end. The
     * cursor is the page to resume at, which the workflow uses to keep one
     * cached step per page.
     */
    backfill: Option.some({
      backfill: (connection, cursor) => {
        const start = cursor === null ? null : Number(cursor);
        /*
         * Captured before the first request so every page is read from the
         * same window. Last.fm's page 1 is always the newest scrobbles, so an
         * unpinned walk would let new scrobbles shift items onto pages that
         * were already read and drop the edges between pages.
         */
        const to = Math.floor(Date.now() / 1000);
        type State = { readonly phase: "probe" } | { readonly phase: "page"; readonly page: number };
        const initial: State =
          start !== null && Number.isInteger(start) && start >= 1
            ? { phase: "page", page: start }
            : { phase: "probe" };

        return Stream.paginate<State, HistoryPage, ServiceError, never>(
          initial,
          (state) => {
            if (state.phase === "probe") {
              return client.recent(connection, { page: 1, to }).pipe(
                Effect.map((page) => {
                  if (page.totalPages <= 1) {
                    return [
                      [{ plays: page.plays, nextCursor: null }],
                      Option.none(),
                    ] as const;
                  }

                  return [
                    [] as const,
                    Option.some({ phase: "page", page: page.totalPages } as const),
                  ] as const;
                }),
              );
            }

            return client.recent(connection, { page: state.page, to }).pipe(
              Effect.map((page) => {
                const previous = state.page - 1;

                return [
                  [
                    {
                      plays: page.plays,
                      nextCursor:
                        previous >= 1 ? String(previous) : null,
                    },
                  ],
                  previous >= 1
                    ? Option.some({ phase: "page", page: previous } as const)
                    : Option.none(),
                ] as const;
              }),
            );
          },
        );
      },
    }),
    nowPlaying: Option.some({
      nowPlaying: (connection) => client.nowPlaying(connection),
    }),
    top: Option.some({
      scope: "full",
      top: (connection, query: TopQuery) => {
        const limit = clamp(query.limit, 1, historyPageSize);

        return Stream.paginate<number, TopPage, ServiceError, never>(
          Math.max(0, query.offset ?? 0),
          (offset) => {
            const page = Math.floor(offset / limit) + 1;
            const skip = offset % limit;

            return client
              .top(connection, query.kind, query.range, limit, page)
              .pipe(
                Effect.map((response) => {
                  const items = response.items.slice(skip);
                  const nextOffset = offset + items.length;
                  const more =
                    items.length > 0 && page < response.totalPages;

                  return [
                    [
                      {
                        items,
                        nextOffset: more ? nextOffset : null,
                      },
                    ],
                    more ? Option.some(nextOffset) : Option.none(),
                  ] as const;
                }),
              );
          },
        );
      },
    }),
    libraryRead: Option.some({
      // Last.fm has no playlists, saved albums or followed artists.
      playlists: () => empty<PlaylistRef>(),
      playlistItems: () => empty<LibraryTrack>(),
      likedTracks: (connection) =>
        Stream.paginate<number, Page<LibraryTrack>, ServiceError, never>(
          1,
          (page) =>
            client.loved(connection, page).pipe(
              Effect.map((response) => {
                const next = page + 1;

                return [
                  [response.items],
                  page < response.totalPages
                    ? Option.some(next)
                    : Option.none(),
                ] as const;
              }),
            ),
        ),
      savedAlbums: () => empty<AlbumRef>(),
      followedArtists: () => empty<ArtistRef>(),
    } satisfies LibraryReader),
    libraryWrite: Option.some({
      // Last.fm can only love a track; the rest are declared as unsupported
      // rather than silently doing nothing.
      createPlaylist: () => notSupported("playlists"),
      addToPlaylist: () => notSupported("playlists"),
      likeTracks: (connection, tracks: readonly TrackRef[]) =>
        Effect.forEach(
          tracks,
          (track) => client.love(connection, track),
          { concurrency: 1, discard: true },
        ),
      saveAlbums: () => notSupported("saved albums"),
      followArtists: () => notSupported("followed artists"),
    } satisfies LibraryWriter),
    catalog: Option.none(),
  });
};
