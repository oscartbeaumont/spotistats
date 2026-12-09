import { Schema } from "effect";

/**
 * The YouTube Data API v3 and Google OAuth shapes this service reads (T16).
 *
 * YouTube fields are optional more often than its docs suggest: a deleted
 * video keeps its row in a playlist without a snippet, a channel can have no
 * description, and a search result's id object only carries `videoId` for
 * videos. A page is decoded as a unit, so anything the mapper can skip is
 * optional here rather than able to fail the whole page.
 */

/** One thumbnail size; YouTube lists them by name, not as an array. */
export const Thumbnail = Schema.Struct({
  url: Schema.String,
  width: Schema.optional(Schema.NullOr(Schema.Finite)),
  height: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type Thumbnail = typeof Thumbnail.Type;

/**
 * The thumbnail set. Keyed by size name rather than ordered, so `maxres` is
 * the largest and `default` the smallest; any of them can be missing.
 */
export const Thumbnails = Schema.Struct({
  default: Schema.optional(Schema.NullOr(Thumbnail)),
  medium: Schema.optional(Schema.NullOr(Thumbnail)),
  high: Schema.optional(Schema.NullOr(Thumbnail)),
  standard: Schema.optional(Schema.NullOr(Thumbnail)),
  maxres: Schema.optional(Schema.NullOr(Thumbnail)),
});

export type Thumbnails = typeof Thumbnails.Type;

/** The text fields every resource carries, HTML-escaped by the API. */
export const Snippet = Schema.Struct({
  title: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  channelId: Schema.optional(Schema.NullOr(Schema.String)),
  channelTitle: Schema.optional(Schema.NullOr(Schema.String)),
  publishedAt: Schema.optional(Schema.NullOr(Schema.String)),
  thumbnails: Schema.optional(Schema.NullOr(Thumbnails)),
});

export type Snippet = typeof Snippet.Type;

/** The next-page marker shared by every list call. */
export interface PageToken {
  readonly nextPageToken?: string | null;
  readonly pageInfo?: {
    readonly totalResults?: number;
    readonly resultsPerPage?: number;
  };
}

/**
 * A list response. `items` is always present on a 200, but a test fixture may
 * omit it; treating it as optional keeps the mapper the only place that
 * decides when a page is empty.
 */
export const paged = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    items: Schema.optional(Schema.Array(item)),
    nextPageToken: Schema.optional(Schema.NullOr(Schema.String)),
    pageInfo: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          totalResults: Schema.optional(Schema.Finite),
          resultsPerPage: Schema.optional(Schema.Finite),
        }),
      ),
    ),
  });

/** A playlist resource from `playlists.list` or `playlists.insert`. */
export const PlaylistResource = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optional(Schema.NullOr(Snippet)),
  status: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        privacyStatus: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  contentDetails: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        itemCount: Schema.optional(Schema.NullOr(Schema.Finite)),
      }),
    ),
  ),
});

export type PlaylistResource = typeof PlaylistResource.Type;

export const PlaylistList = paged(PlaylistResource);

/** The video a playlist row points at, and who uploaded it. */
export const PlaylistItemResource = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        title: Schema.optional(Schema.NullOr(Schema.String)),
        description: Schema.optional(Schema.NullOr(Schema.String)),
        publishedAt: Schema.optional(Schema.NullOr(Schema.String)),
        channelId: Schema.optional(Schema.NullOr(Schema.String)),
        channelTitle: Schema.optional(Schema.NullOr(Schema.String)),
        // Newer responses name the uploader separately from the playlist
        // owner, which is what a playlist read needs to identify the artist.
        videoOwnerChannelId: Schema.optional(Schema.NullOr(Schema.String)),
        videoOwnerChannelTitle: Schema.optional(Schema.NullOr(Schema.String)),
        position: Schema.optional(Schema.NullOr(Schema.Finite)),
        thumbnails: Schema.optional(Schema.NullOr(Thumbnails)),
        resourceId: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              kind: Schema.optional(Schema.NullOr(Schema.String)),
              videoId: Schema.optional(Schema.NullOr(Schema.String)),
            }),
          ),
        ),
      }),
    ),
  ),
  contentDetails: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        videoId: Schema.optional(Schema.NullOr(Schema.String)),
        videoPublishedAt: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

export type PlaylistItemResource = typeof PlaylistItemResource.Type;

export const PlaylistItemList = paged(PlaylistItemResource);

/** A channel the user subscribes to. */
export const SubscriptionResource = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        title: Schema.optional(Schema.NullOr(Schema.String)),
        description: Schema.optional(Schema.NullOr(Schema.String)),
        channelId: Schema.optional(Schema.NullOr(Schema.String)),
        thumbnails: Schema.optional(Schema.NullOr(Thumbnails)),
        resourceId: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              kind: Schema.optional(Schema.NullOr(Schema.String)),
              channelId: Schema.optional(Schema.NullOr(Schema.String)),
            }),
          ),
        ),
      }),
    ),
  ),
});

export type SubscriptionResource = typeof SubscriptionResource.Type;

export const SubscriptionList = paged(SubscriptionResource);

/** A video search hit; only the id and snippet are available from search. */
export const SearchResult = Schema.Struct({
  id: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        kind: Schema.optional(Schema.NullOr(Schema.String)),
        videoId: Schema.optional(Schema.NullOr(Schema.String)),
        channelId: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  snippet: Schema.optional(Schema.NullOr(Snippet)),
});

export type SearchResult = typeof SearchResult.Type;

export const SearchList = paged(SearchResult);

/** A video resource from `videos.list`; `duration` is ISO 8601. */
export const VideoResource = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optional(Schema.NullOr(Snippet)),
  contentDetails: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        duration: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

export type VideoResource = typeof VideoResource.Type;

export const VideoList = paged(VideoResource);

/** Just the topic categories, the API's only "this channel is music" signal. */
export const ChannelResource = Schema.Struct({
  id: Schema.String,
  topicDetails: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        topicCategories: Schema.optional(Schema.Array(Schema.String)),
      }),
    ),
  ),
});

export type ChannelResource = typeof ChannelResource.Type;

export const ChannelList = paged(ChannelResource);

/** What `https://oauth2.googleapis.com/token` returns. */
export const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.optional(Schema.NullOr(Schema.String)),
  expires_in: Schema.optional(Schema.NullOr(Schema.Finite)),
  refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
  // Google sends the granted scopes on a code exchange and omits `scope` on a
  // refresh that did not change them; T11 falls back to the requested set.
  scope: Schema.optional(Schema.NullOr(Schema.String)),
  id_token: Schema.optional(Schema.NullOr(Schema.String)),
});

export type TokenResponse = typeof TokenResponse.Type;

/** The OIDC userinfo endpoint: the `sub` is the identity YouTube shares. */
export const UserInfo = Schema.Struct({
  sub: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  email: Schema.optional(Schema.NullOr(Schema.String)),
  verified_email: Schema.optional(Schema.NullOr(Schema.Boolean)),
  picture: Schema.optional(Schema.NullOr(Schema.String)),
});

export type UserInfo = typeof UserInfo.Type;
