import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

/**
 * The shared contract between the Spotistats client and its worker.
 *
 * Both sides import this module. The server implements it with `HttpApiBuilder`
 * and the browser consumes it with `HttpApiClient`, so the success and error
 * types on the client are derived from the same schemas the server encodes.
 */

const RecentListen = Schema.Struct({
  playedAt: Schema.String,
  playedAtMs: Schema.Finite,
  name: Schema.String,
  albumName: Schema.NullOr(Schema.String),
  artistNames: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
});

export const TrackingStatus = Schema.Struct({
  enabled: Schema.Boolean,
  consentedAt: Schema.NullOr(Schema.Finite),
  /** When the stored Spotify authorization lapses; refresh tokens last six months. */
  authorizationExpiresAt: Schema.NullOr(Schema.Finite),
  lastReadAt: Schema.NullOr(Schema.Finite),
  disabledAt: Schema.NullOr(Schema.Finite),
  lastPlayedAtMs: Schema.NullOr(Schema.Finite),
  lastSuccessAt: Schema.NullOr(Schema.Finite),
  lastError: Schema.NullOr(Schema.String),
  listenCount: Schema.Finite,
  recent: Schema.Array(RecentListen),
});

export type TrackingStatus = typeof TrackingStatus.Type;

/** Cheap, non-mutating access check used by the overview's weekly mode. */
export const WeeklyAccess = Schema.Struct({
  enabled: Schema.Boolean,
  firstPlayedAtMs: Schema.NullOr(Schema.Finite),
});

export type WeeklyAccess = typeof WeeklyAccess.Type;

export const WeeklySummary = Schema.Struct({
  weekStart: Schema.String,
  listens: Schema.Finite,
  tracks: Schema.Finite,
  listeningMs: Schema.Finite,
  activeDays: Schema.Finite,
});

export type WeeklySummary = typeof WeeklySummary.Type;

export const WeeklyHistory = Schema.Struct({
  weeks: Schema.Array(WeeklySummary),
  hasMore: Schema.Boolean,
});

export type WeeklyHistory = typeof WeeklyHistory.Type;

export interface WeeklyHistoryQuery {
  readonly tzOffset: number;
  readonly page: number;
  readonly limit: number;
}

export const RefreshResult = Schema.Struct({
  queued: Schema.Boolean,
});

export type RefreshResult = typeof RefreshResult.Type;

const TopTrack = Schema.Struct({
  trackId: Schema.String,
  name: Schema.String,
  artistNames: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  listens: Schema.Finite,
});

const TopArtist = Schema.Struct({
  name: Schema.String,
  listens: Schema.Finite,
  tracks: Schema.Finite,
});

export const DiscoveryTrack = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  artistNames: Schema.String,
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  listens: Schema.Finite,
  lastPlayedAtMs: Schema.Finite,
});

export type DiscoveryTrack = typeof DiscoveryTrack.Type;

export const DiscoveryHistory = Schema.Struct({
  seeds: Schema.Array(Schema.String),
  rediscovery: Schema.Array(DiscoveryTrack),
});

export type DiscoveryHistory = typeof DiscoveryHistory.Type;

export const InsightsRange = Schema.Literals([
  "all",
  "week",
  "month",
  "sixMonths",
  "custom",
]);

export type InsightsRange = typeof InsightsRange.Type;

export interface InsightsQuery {
  readonly tzOffset: number;
  readonly range: InsightsRange;
  readonly fromMs: number | null;
  readonly toMs: number | null;
}

/**
 * The equal-length period before the requested one, for the overview's deltas
 * (T29). Only totals and the streak are reported: the page compares numbers,
 * not lists.
 */
export const PreviousInsights = Schema.Struct({
  fromMs: Schema.Finite,
  toMs: Schema.Finite,
  listens: Schema.Finite,
  tracks: Schema.Finite,
  artists: Schema.Finite,
  listeningMs: Schema.Finite,
  activeDays: Schema.Finite,
  streak: Schema.Struct({
    current: Schema.Finite,
    longest: Schema.Finite,
  }),
});

export type PreviousInsights = typeof PreviousInsights.Type;

/**
 * Aggregates derived from the listens Spotistats collected itself. Spotify
 * only exposes a short recently-played window, so these are the numbers that
 * can only come from keeping history server-side.
 */
export const ListeningInsights = Schema.Struct({
  generatedAt: Schema.Finite,
  totals: Schema.Struct({
    listens: Schema.Finite,
    tracks: Schema.Finite,
    artists: Schema.Finite,
    listeningMs: Schema.Finite,
    activeDays: Schema.Finite,
    firstPlayedAtMs: Schema.NullOr(Schema.Finite),
    lastPlayedAtMs: Schema.NullOr(Schema.Finite),
  }),
  streak: Schema.Struct({
    current: Schema.Finite,
    longest: Schema.Finite,
    longestEndedOn: Schema.NullOr(Schema.String),
  }),
  /** Listens per local hour of day, index 0 is midnight. */
  hours: Schema.Array(Schema.Finite),
  /** Listens per local weekday, index 0 is Monday. */
  weekdays: Schema.Array(Schema.Finite),
  /** Adaptive trend buckets: daily for short ranges, monthly for long ones. */
  trend: Schema.Array(
    Schema.Struct({
      bucket: Schema.String,
      listens: Schema.Finite,
      /** Total track time for the bucket, so a chart can weigh plays by time. */
      listeningMs: Schema.Finite,
    }),
  ),
  trendUnit: Schema.Literals(["day", "month"]),
  topTracks: Schema.Array(TopTrack),
  topArtists: Schema.Array(TopArtist),
  /** Tracks heard exactly once: your long tail. */
  onePlayTracks: Schema.Finite,
  /** Listens between 22:00 and 05:00 local time. */
  lateNightListens: Schema.Finite,
  busiestDay: Schema.NullOr(
    Schema.Struct({ date: Schema.String, listens: Schema.Finite }),
  ),
  /** Absent for all-time reads and for the legacy Spotify-only endpoint. */
  previous: Schema.optional(PreviousInsights),
});

export type ListeningInsights = typeof ListeningInsights.Type;

export const WeeklyInsights = Schema.Struct({
  weekStart: Schema.String,
  weekEnd: Schema.String,
  isPartial: Schema.Boolean,
  insights: ListeningInsights,
});

export type WeeklyInsights = typeof WeeklyInsights.Type;

const ExportedListen = Schema.Struct({
  id: Schema.String,
  playedAt: Schema.String,
  playedAtMs: Schema.Finite,
  trackId: Schema.String,
  trackName: Schema.String,
  artistNames: Schema.NullOr(Schema.String),
  albumName: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Finite),
  contextType: Schema.NullOr(Schema.String),
  contextUri: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
});

/** Everything Spotistats stores about a user's listening history. */
export const ListeningExport = Schema.Struct({
  exportedAt: Schema.Finite,
  spotifyUserId: Schema.String,
  listenCount: Schema.Finite,
  listens: Schema.Array(ExportedListen),
});

export type ListeningExport = typeof ListeningExport.Type;

export type ExportedListen = typeof ExportedListen.Type;

/** A CSV response is sent as text so a large export never becomes a JSON tree. */
const Csv = HttpApiSchema.asText({ contentType: "text/csv; charset=utf-8" })(
  Schema.String,
);

/**
 * An upstream dependency (Spotify or the database) rejected or failed a call.
 * The client receives this as a typed 502 instead of a generic 500.
 */
export class UpstreamError extends Schema.TaggedError<UpstreamError, { readonly brand: unique symbol }>()(
  "UpstreamError",
  {
    service: Schema.String,
    message: Schema.String,
    /** The HTTP status the upstream returned, when there was one. */
    status: Schema.NullOr(Schema.Finite),
    /** Spotify's `Retry-After`, in milliseconds, when it asked us to wait. */
    retryAfterMs: Schema.optional(Schema.Finite),
  },
) {}

const trackingErrors = [
  HttpApiError.Unauthorized,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

const weeklyErrors = [
  ...trackingErrors,
  HttpApiError.Forbidden,
  HttpApiError.BadRequest,
] as const;

const WeekStart = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
);

const bearer = { authorization: Schema.optional(Schema.String) } as const;

const del = HttpApiEndpoint.make("DELETE");

export const AccountGroup = HttpApiGroup.make("account").add(
  HttpApiEndpoint.get("discoveryHistory", "/api/account/discovery", {
    headers: bearer,
    success: DiscoveryHistory,
    error: trackingErrors,
  }),
  HttpApiEndpoint.post("discoveryKnown", "/api/account/discovery/known", {
    headers: bearer,
    payload: Schema.Struct({ ids: Schema.Array(Schema.String.check(Schema.isMaxLength(128))).check(Schema.isMaxLength(200)) }),
    success: Schema.Array(Schema.String),
    error: trackingErrors,
  }),
  HttpApiEndpoint.get("status", "/api/account/stats", {
    headers: bearer,
    success: TrackingStatus,
    error: trackingErrors,
  }),
  HttpApiEndpoint.get("weeklyAccess", "/api/account/stats/weeks/access", {
    headers: bearer,
    success: WeeklyAccess,
    error: trackingErrors,
  }),
  HttpApiEndpoint.get("weeklyHistory", "/api/account/stats/weeks", {
    headers: bearer,
    query: {
      tzOffset: Schema.optional(Schema.FiniteFromString),
      page: Schema.optional(Schema.FiniteFromString),
      limit: Schema.optional(Schema.FiniteFromString),
    },
    success: WeeklyHistory,
    error: weeklyErrors,
  }),
  HttpApiEndpoint.get("weeklyInsights", "/api/account/stats/weeks/:weekStart", {
    headers: bearer,
    params: { weekStart: WeekStart },
    query: {
      tzOffset: Schema.optional(Schema.FiniteFromString),
    },
    success: WeeklyInsights,
    error: weeklyErrors,
  }),
  HttpApiEndpoint.get("insights", "/api/account/stats/insights", {
    headers: bearer,
    query: {
      tzOffset: Schema.optional(Schema.FiniteFromString),
      range: Schema.optional(InsightsRange),
      fromMs: Schema.optional(Schema.FiniteFromString),
      toMs: Schema.optional(Schema.FiniteFromString),
    },
    success: ListeningInsights,
    error: trackingErrors,
  }),
  HttpApiEndpoint.get("exportJson", "/api/account/stats/export/json", {
    headers: bearer,
    success: ListeningExport,
    error: trackingErrors,
  }),
  HttpApiEndpoint.get("exportCsv", "/api/account/stats/export/csv", {
    headers: bearer,
    success: Csv,
    error: trackingErrors,
  }),
  HttpApiEndpoint.post("refresh", "/api/account/stats/refresh", {
    headers: bearer,
    success: RefreshResult,
    error: trackingErrors,
  }),
  del("disable", "/api/account/stats", {
    headers: bearer,
    success: TrackingStatus,
    error: trackingErrors,
  }),
  del("deleteData", "/api/account/stats/all", {
    headers: bearer,
    success: TrackingStatus,
    error: trackingErrors,
  }),
);

/** Every music service a Spotistats account can connect (ARCHITECTURE §6). */
export const ServiceId = Schema.Literals([
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
]);

export type ServiceId = typeof ServiceId.Type;

/** Feature flags that are not scoped to one music service (ARCHITECTURE §9). */
export const FeatureKey = Schema.Literals([
  "feature-transfers",
  "feature-public-profiles",
  "feature-file-imports",
]);

export type FeatureKey = typeof FeatureKey.Type;

/** How much of one library category a service can do. */
export const LibraryAccess = Schema.Literals(["none", "read", "readwrite"]);

export type LibraryAccess = typeof LibraryAccess.Type;

/**
 * What a service's history source can report: nothing, exact timestamps or
 * approximate ones (Apple's recent-items poll, which is labelled as such).
 */
export const HistoryPrecision = Schema.Literals(["none", "exact", "approx"]);

export type HistoryPrecision = typeof HistoryPrecision.Type;

/** Whether a service has native top rankings, and whether they cover every range. */
export const TopLists = Schema.Literals(["none", "partial", "full"]);

export type TopLists = typeof TopLists.Type;

/** How a service accepts library writes, which sizes a transfer's batches. */
export const WriteBatch = Schema.Literals([
  "none",
  "single",
  "batch",
  "whole-list",
]);

export type WriteBatch = typeof WriteBatch.Type;

/**
 * What one service can do (ARCHITECTURE §6.3).
 *
 * This is data, not a call: the UI asks whether a transfer target can accept
 * saved albums before offering the checkbox, and a workflow checks the same
 * answer instead of discovering the gap halfway through a write. It lives in
 * the shared contract because `GET /api/config` carries it to the client and
 * both sides must read one shape.
 */
export const Capabilities = Schema.Struct({
  /** The service can identify a user through sign-in. */
  signIn: Schema.Boolean,
  history: Schema.Struct({
    api: HistoryPrecision,
    /** A full-history backfill exists (Last.fm), not just an incremental poll. */
    backfill: Schema.Boolean,
    /** A file export can supply exact history (Spotify, Apple, YouTube). */
    fileImport: Schema.Boolean,
  }),
  nowPlaying: Schema.Boolean,
  topLists: TopLists,
  library: Schema.Struct({
    playlists: LibraryAccess,
    likedTracks: LibraryAccess,
    savedAlbums: LibraryAccess,
    followedArtists: LibraryAccess,
  }),
  catalog: Schema.Struct({ isrc: Schema.Boolean, search: Schema.Boolean }),
  writeBatch: WriteBatch,
});

export type Capabilities = typeof Capabilities.Type;

/**
 * `GET /api/config`: what the app may offer this request's account right
 * now. Disabled services and features are absent from the UI, and their
 * routes refuse the request, so the client and the worker read one answer.
 * Capabilities travel even when a service is off, so the landing page can say
 * what is planned and the UI can explain why a transfer target is disabled.
 */
export const Config = Schema.Struct({
  services: Schema.Record(
    ServiceId,
    Schema.Struct({ enabled: Schema.Boolean, capabilities: Capabilities }),
  ),
  features: Schema.Record(FeatureKey, Schema.Boolean),
});

export type Config = typeof Config.Type;

/** Public: the landing page and every signed-in page need it before auth. */
export const ConfigGroup = HttpApiGroup.make("config").add(
  HttpApiEndpoint.get("config", "/api/config", {
    success: Config,
  }),
);

/** The signed-in person, without anything that identifies a device. */
export const SessionAccount = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  /** IANA name; every day and hour in the UI is local to this (ARCHITECTURE §4). */
  timezone: Schema.String,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
});

export type SessionAccount = typeof SessionAccount.Type;

/**
 * One connected service, as Settings needs it.
 *
 * Deliberately no token, cursor or account id: the browser is told what it can
 * show, and nothing it could replay (ARCHITECTURE §5). `scopes` is included so
 * the UI can ask for write scopes before a restore or transfer.
 */
export const SessionIdentity = Schema.Struct({
  id: Schema.String,
  service: ServiceId,
  externalUserId: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
  /** Space-separated, exactly as the provider granted them. */
  scopes: Schema.String,
  status: Schema.Literals(["active", "reauth_required", "revoked"]),
  historySync: Schema.Literals(["on", "off", "paused"]),
  historyConsentedAt: Schema.NullOr(Schema.Finite),
  lastSyncAt: Schema.NullOr(Schema.Finite),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.Finite,
});

export type SessionIdentity = typeof SessionIdentity.Type;

/** `GET /api/session`: who is signed in, what is connected and what is on. */
export const SessionResponse = Schema.Struct({
  account: SessionAccount,
  identities: Schema.Array(SessionIdentity),
  flags: Config,
});

export type SessionResponse = typeof SessionResponse.Type;

const sessionErrors = [
  HttpApiError.Unauthorized,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

export const SessionGroup = HttpApiGroup.make("session").add(
  HttpApiEndpoint.get("session", "/api/session", {
    success: SessionResponse,
    error: sessionErrors,
  }),
  /**
   * Idempotent on purpose: a stale cookie still gets cleared, so the browser
   * cannot stay stuck in a signed-in-looking state after the row vanished.
   */
  HttpApiEndpoint.post("logout", "/api/session/logout", {
    error: sessionErrors,
  }),
);

/** The ranges the overview and top pages offer (ARCHITECTURE §12). */
export const StatsRange = Schema.Literals([
  "7d",
  "30d",
  "6m",
  "1y",
  "all",
  "custom",
]);

export type StatsRange = typeof StatsRange.Type;

/** The period a public profile summarises (ARCHITECTURE §11). */
export const PublicSummaryPeriod = Schema.Literals(["30d", "6m", "1y", "all"]);

export type PublicSummaryPeriod = typeof PublicSummaryPeriod.Type;

/** An ISO calendar day, so date inputs need no timezone arithmetic. */
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

export const TopKind = Schema.Literals(["tracks", "artists", "albums"]);

export type TopKind = typeof TopKind.Type;

const TopTrackRow = Schema.Struct({
  type: Schema.Literal("track"),
  /** Null for a track no service mapping survived: it still counts. */
  service: Schema.NullOr(ServiceId),
  trackId: Schema.String,
  name: Schema.String,
  artistNames: Schema.NullOr(Schema.String),
  album: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  listens: Schema.Finite,
});

const TopArtistRow = Schema.Struct({
  type: Schema.Literal("artist"),
  name: Schema.String,
  listens: Schema.Finite,
  tracks: Schema.Finite,
});

const TopAlbumRow = Schema.Struct({
  type: Schema.Literal("album"),
  name: Schema.String,
  artistNames: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  listens: Schema.Finite,
  tracks: Schema.Finite,
});

/** One page of a history-derived top list, newest numbers first. */
export const TopPage = Schema.Struct({
  kind: TopKind,
  rows: Schema.Array(Schema.Union([TopTrackRow, TopArtistRow, TopAlbumRow])),
  hasMore: Schema.Boolean,
  /** The offset to request next, or null on the last page. */
  nextOffset: Schema.NullOr(Schema.Finite),
});

export type TopPage = typeof TopPage.Type;

/**
 * A public profile's summary (ARCHITECTURE §11): high-level totals and top
 * lists only, never a timestamp, a recent play or a per-day breakdown.
 */
export const PublicSummary = Schema.Struct({
  period: PublicSummaryPeriod,
  listens: Schema.Finite,
  listeningMs: Schema.Finite,
  artists: Schema.Finite,
  streak: Schema.Struct({
    current: Schema.Finite,
    longest: Schema.Finite,
  }),
  topArtists: Schema.Array(
    Schema.Struct({ name: Schema.String, listens: Schema.Finite }),
  ),
  topTracks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      artistNames: Schema.NullOr(Schema.String),
    }),
  ),
});

export type PublicSummary = typeof PublicSummary.Type;

/** The newest canonical plays, for the overview's recent list. */
export const RecentPlay = Schema.Struct({
  playedAtMs: Schema.Finite,
  source: Schema.String,
  precision: Schema.Literals(["exact", "approx"]),
  title: Schema.String,
  artists: Schema.Array(Schema.String),
  album: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Finite),
  imageUrl: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
});

export type RecentPlay = typeof RecentPlay.Type;

const ExportedTrack = Schema.Struct({
  service: ServiceId,
  id: Schema.String,
  title: Schema.String,
  artists: Schema.Array(Schema.String),
  album: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Finite),
  isrc: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
});

const ExportedPlay = Schema.Struct({
  track: ExportedTrack,
  source: Schema.String,
  sourcePlayId: Schema.String,
  playedAtMs: Schema.Finite,
  msPlayed: Schema.NullOr(Schema.Finite),
  precision: Schema.Literals(["exact", "approx"]),
});

/** Every canonical play, in the service-agnostic shape the store holds. */
export const HistoryExport = Schema.Struct({
  exportedAt: Schema.Finite,
  playCount: Schema.Finite,
  plays: Schema.Array(ExportedPlay),
});

export type HistoryExport = typeof HistoryExport.Type;

const statsErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.BadRequest,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

/**
 * The stats reads (ARCHITECTURE §12). Everything here comes from the account's
 * UserStore, already merged and deduped across sources.
 */
export const StatsGroup = HttpApiGroup.make("stats").add(
  HttpApiEndpoint.get("insights", "/api/stats/insights", {
    query: {
      range: Schema.optional(StatsRange),
      from: Schema.optional(Day),
      to: Schema.optional(Day),
    },
    success: ListeningInsights,
    error: statsErrors,
  }),
  HttpApiEndpoint.get("weeks", "/api/stats/weeks", {
    query: {
      /** The oldest week already shown; the page starts with older ones. */
      cursor: Schema.optional(WeekStart),
      limit: Schema.optional(Schema.FiniteFromString),
    },
    success: WeeklyHistory,
    error: statsErrors,
  }),
  HttpApiEndpoint.get("week", "/api/stats/weeks/:weekStart", {
    params: { weekStart: WeekStart },
    success: WeeklyInsights,
    error: statsErrors,
  }),
  HttpApiEndpoint.get("top", "/api/stats/top/:kind", {
    params: { kind: TopKind },
    query: {
      range: Schema.optional(StatsRange),
      from: Schema.optional(Day),
      to: Schema.optional(Day),
      limit: Schema.optional(Schema.FiniteFromString),
      offset: Schema.optional(Schema.FiniteFromString),
      /** Native service rankings arrive with T12 and T14. */
      source: Schema.optional(Schema.Literal("history")),
    },
    success: TopPage,
    error: statsErrors,
  }),
  HttpApiEndpoint.get("recent", "/api/stats/recent", {
    query: { limit: Schema.optional(Schema.FiniteFromString) },
    success: Schema.Array(RecentPlay),
    error: statsErrors,
  }),
  HttpApiEndpoint.get("exportJson", "/api/stats/export.json", {
    success: HistoryExport,
    error: statsErrors,
  }),
  HttpApiEndpoint.get("exportCsv", "/api/stats/export.csv", {
    success: Csv,
    error: statsErrors,
  }),
);

export const Api = HttpApi.make("spotistats")
  .add(AccountGroup)
  .add(ConfigGroup)
  .add(SessionGroup)
  .add(StatsGroup);

export type Api = typeof Api;
