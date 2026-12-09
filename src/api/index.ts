import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { MergeGroup } from "./account";
import { BackupGroup } from "./backups";
import { UpstreamError } from "./errors";
import { ImportGroup } from "./imports";
import { JobGroup } from "./jobs";
import { ServiceId } from "./services";
import { TransferGroup } from "./transfers";

export { ServiceId } from "./services";
export {
  MergeAccountSummary,
  MergePreview,
  MergeOfferRejected,
  MergeRequest,
} from "./account";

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
  /**
   * Listens per bucket of the same unit as the current `trend`, oldest first.
   * The daily chart pairs the two by index; denser or sparser periods would
   * misalign the bars, so the store fills every empty day with a zero.
   */
  trend: Schema.Array(Schema.Finite),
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
    /** Tracks whose first play falls inside the range: new to you. */
    newTracks: Schema.Finite,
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

export { UpstreamError } from "./errors";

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

/**
 * Where a top list comes from (ARCHITECTURE §12): the plays Spotistats kept,
 * or a service's own ranking, which also covers listening that predates us.
 */
export const TopListSource = Schema.Literals(["history", "spotify", "lastfm"]);

export type TopListSource = typeof TopListSource.Type;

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
  /** Plays we counted; null for a service ranking, which has no counts. */
  listens: Schema.NullOr(Schema.Finite),
});

const TopArtistRow = Schema.Struct({
  type: Schema.Literal("artist"),
  service: Schema.NullOr(ServiceId),
  name: Schema.String,
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  listens: Schema.NullOr(Schema.Finite),
  tracks: Schema.NullOr(Schema.Finite),
});

const TopAlbumRow = Schema.Struct({
  type: Schema.Literal("album"),
  service: Schema.NullOr(ServiceId),
  name: Schema.String,
  artistNames: Schema.NullOr(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  listens: Schema.NullOr(Schema.Finite),
  tracks: Schema.NullOr(Schema.Finite),
});

/** One page of a top list, most listened (or highest ranked) first. */
export const TopPage = Schema.Struct({
  kind: TopKind,
  source: TopListSource,
  rows: Schema.Array(Schema.Union([TopTrackRow, TopArtistRow, TopAlbumRow])),
  hasMore: Schema.Boolean,
  /** The offset to request next, or null on the last page. */
  nextOffset: Schema.NullOr(Schema.Finite),
  /**
   * How many rows the whole list has, sent on the first page only. A service
   * ranking may not know (null); the page then omits the total.
   */
  total: Schema.NullOr(Schema.Finite),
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

/** The totals block of a public profile, once the owner publishes it. */
export const PublicProfileTotals = Schema.Struct({
  listens: Schema.Finite,
  listeningMs: Schema.Finite,
  artists: Schema.Finite,
  streak: Schema.Struct({
    current: Schema.Finite,
    longest: Schema.Finite,
  }),
});

export type PublicProfileTotals = typeof PublicProfileTotals.Type;

/**
 * What `GET /@name` renders (ARCHITECTURE §11).
 *
 * Every section the owner hid is `null`, not merely unrendered, so a hidden
 * block's data never reaches the page, its HTML or its meta tags. The page is
 * server-rendered, so this schema is also what the document embeds for
 * hydration, and the client decodes it with the same definition.
 */
export const PublicProfile = Schema.Struct({
  username: Schema.String,
  displayName: Schema.String,
  /** Present only when the owner publishes an avatar. */
  avatarUrl: Schema.NullOr(Schema.String),
  period: PublicSummaryPeriod,
  totals: Schema.NullOr(PublicProfileTotals),
  topArtists: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ name: Schema.String, listens: Schema.Finite }),
    ),
  ),
  topTracks: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        artistNames: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  /** The `v` query on the share card's URL; recomputed at most hourly. */
  summaryVersion: Schema.String,
  /** When the summary was last recomputed, for the page's "updated" line. */
  updatedAt: Schema.Finite,
});

export type PublicProfile = typeof PublicProfile.Type;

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
      source: Schema.optional(TopListSource),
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

/**
 * Why a username cannot be used (ARCHITECTURE §11). The form shows one line of
 * help, so a rejected name names its single failing rule.
 */
export const UsernameReason = Schema.Literals([
  "length",
  "characters",
  "reserved",
  "impersonation",
  "profanity",
  "pattern",
]);

export type UsernameReason = typeof UsernameReason.Type;

/** The profile settings Settings and the public page both read. */
export const ProfileView = Schema.Struct({
  username: Schema.NullOr(Schema.String),
  isPublic: Schema.Boolean,
  showTotals: Schema.Boolean,
  showTopArtists: Schema.Boolean,
  showTopTracks: Schema.Boolean,
  showAvatar: Schema.Boolean,
  period: PublicSummaryPeriod,
  /** When the weekly rename cooldown ends; null when a rename is available. */
  nextRenameAt: Schema.NullOr(Schema.Finite),
});

export type ProfileView = typeof ProfileView.Type;

/** A partial update: an omitted field keeps its stored value. */
export const ProfileSettingsPatch = Schema.Struct({
  /**
   * The name shown in the app and on the public page. It belongs to the
   * account rather than the profile row, but saving one form should be one
   * request (T33).
   */
  displayName: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 80))),
  isPublic: Schema.optional(Schema.Boolean),
  showTotals: Schema.optional(Schema.Boolean),
  showTopArtists: Schema.optional(Schema.Boolean),
  showTopTracks: Schema.optional(Schema.Boolean),
  showAvatar: Schema.optional(Schema.Boolean),
  period: Schema.optional(PublicSummaryPeriod),
});

export type ProfileSettingsPatch = typeof ProfileSettingsPatch.Type;

/**
 * The answer to "can I have this name?".
 *
 * `reason` is a validation problem; null with `available: false` means the name
 * is well formed but somebody else holds it, which the UI words differently.
 */
export const UsernameAvailability = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.NullOr(UsernameReason),
});

export type UsernameAvailability = typeof UsernameAvailability.Type;

/** A name the rules reject; 400. */
export class UsernameInvalid extends Schema.TaggedError<UsernameInvalid, { readonly brand: unique symbol }>()(
  "UsernameInvalid",
  { reason: UsernameReason },
) {}

/** A well-formed name another account holds; 409. */
export class UsernameTaken extends Schema.TaggedError<UsernameTaken, { readonly brand: unique symbol }>()(
  "UsernameTaken",
  {},
) {}

/** The weekly rename cooldown has not elapsed; 429 with the moment it does. */
export class UsernameCooldown extends Schema.TaggedError<UsernameCooldown, { readonly brand: unique symbol }>()(
  "UsernameCooldown",
  { retryAt: Schema.Finite },
) {}

/** Too many availability checks from one address; 429. */
export class RateLimited extends Schema.TaggedError<RateLimited, { readonly brand: unique symbol }>()(
  "RateLimited",
  { retryAfterMs: Schema.Finite },
) {}

const profileErrors = [
  HttpApiError.Unauthorized,
  HttpApiSchema.status(502)(UpstreamError),
] as const;

/**
 * `feature-public-profiles` off makes the username routes 404, exactly as a
 * disabled service 404s its auth routes: a client that has the feature cached
 * must not learn why it went away (ARCHITECTURE §9).
 */
const usernameErrors = [
  ...profileErrors,
  HttpApiError.NotFound,
  HttpApiSchema.status(429)(RateLimited),
] as const;

const claimUsernameErrors = [
  ...usernameErrors,
  HttpApiSchema.status(400)(UsernameInvalid),
  HttpApiSchema.status(409)(UsernameTaken),
  HttpApiSchema.status(429)(UsernameCooldown),
] as const;

/** Profile settings and the username claim (ARCHITECTURE §11, §12). */
export const ProfileGroup = HttpApiGroup.make("profile").add(
  HttpApiEndpoint.get("profile", "/api/profile", {
    success: ProfileView,
    error: profileErrors,
  }),
  HttpApiEndpoint.put("updateProfile", "/api/profile", {
    payload: ProfileSettingsPatch,
    success: ProfileView,
    error: [...profileErrors, HttpApiError.BadRequest],
  }),
  HttpApiEndpoint.post("claimUsername", "/api/profile/username", {
    payload: Schema.Struct({
      // Bounded before validation: a huge body is a bad request, not a name.
      username: Schema.String.check(Schema.isMaxLength(64)),
    }),
    success: ProfileView,
    error: claimUsernameErrors,
  }),
  HttpApiEndpoint.get("usernameAvailable", "/api/usernames/:name/available", {
    params: { name: Schema.String.check(Schema.isMaxLength(64)) },
    success: UsernameAvailability,
    error: usernameErrors,
  }),
  /**
   * Deletes the signed-in account and everything it stores (T33).
   *
   * The typed confirmation is checked again on the server: the browser's
   * disabled button is a convenience, not the guard, and a DELETE with the
   * wrong word must not be able to remove an account.
   */
  del("deleteAccount", "/api/account", {
    query: {
      confirm: Schema.String.check(Schema.isMaxLength(64)),
    },
    success: Schema.Struct({ deleted: Schema.Literal(true) }),
    error: [
      HttpApiError.Unauthorized,
      HttpApiError.BadRequest,
      HttpApiSchema.status(502)(UpstreamError),
    ],
  }),
);

/**
 * The Apple Music bridge's shared shapes (T15, ARCHITECTURE §5, §12).
 *
 * Sign in with Apple proves the identity; MusicKit JS then mints a Music User
 * Token in the browser with a developer token from this Worker. The routes
 * themselves are raw handlers beside the OAuth ones, because the MusicKit step
 * is a same-origin browser flow rather than part of the JSON API.
 */
export const AppleDeveloperToken = Schema.Struct({
  token: Schema.String,
  /** Milliseconds since the epoch, from the JWT's `exp`. */
  expiresAt: Schema.Finite,
});

export type AppleDeveloperToken = typeof AppleDeveloperToken.Type;

export const AppleMusicToken = Schema.Struct({
  // Apple Music User Tokens are opaque JWTs; the bound keeps a huge body out.
  musicUserToken: Schema.String.check(Schema.isBetweenLength(1, 4_096)),
});

export type AppleMusicToken = typeof AppleMusicToken.Type;

/** What Settings shows after MusicKit has authorised the account. */
export const AppleMusicConnection = Schema.Struct({
  connected: Schema.Literal(true),
  /** The account's Apple Music storefront, for the connection label. */
  storefront: Schema.String,
});

export type AppleMusicConnection = typeof AppleMusicConnection.Type;

/**
 * One linked service account as Settings shows it (T33).
 *
 * The identity is the session's own view, so no token or cursor can slip out
 * through this route, and `plays` is the count the disconnect dialog needs to
 * say exactly what deleting history would remove.
 */
export const Connection = Schema.Struct({
  identity: SessionIdentity,
  plays: Schema.Finite,
});

export type Connection = typeof Connection.Type;

/** `GET /api/connections`: every linked identity, including paused services. */
export const ConnectionsView = Schema.Struct({
  connections: Schema.Array(Connection),
});

export type ConnectionsView = typeof ConnectionsView.Type;

/** `PATCH /api/connections/:id`: the history-sync switch. */
export const ConnectionHistorySync = Schema.Struct({
  historySync: Schema.Literals(["on", "off"]),
});

export type ConnectionHistorySync = typeof ConnectionHistorySync.Type;

/** `DELETE /api/connections/:id`: how many plays the confirmation removed. */
export const DisconnectResult = Schema.Struct({
  deletedPlays: Schema.Finite,
});

export type DisconnectResult = typeof DisconnectResult.Type;

const connectionErrors = [
  HttpApiError.Unauthorized,
  HttpApiError.NotFound,
  HttpApiError.Conflict,
  HttpApiSchema.status(429)(RateLimited),
  HttpApiSchema.status(502)(UpstreamError),
] as const;

const deleteConnection = HttpApiEndpoint.make("DELETE");

/**
 * Connections (T13 refresh, T33 list, sync switch and disconnect).
 *
 * The quarter-hour cron is the normal sync path; the manual refresh is the
 * "Refresh" button. A connection belonging to somebody else, or to a service
 * this build does not offer, is a 404 rather than a 403: the route must not
 * confirm that another account's connection exists.
 */
export const ConnectionsGroup = HttpApiGroup.make("connections").add(
  HttpApiEndpoint.get("list", "/api/connections", {
    success: ConnectionsView,
    error: connectionErrors,
  }),
  HttpApiEndpoint.post("sync", "/api/connections/:id/sync", {
    params: { id: Schema.String.check(Schema.isMaxLength(64)) },
    success: RefreshResult,
    error: connectionErrors,
  }),
  HttpApiEndpoint.make("PATCH")("update", "/api/connections/:id", {
    params: { id: Schema.String.check(Schema.isMaxLength(64)) },
    payload: ConnectionHistorySync,
    success: Connection,
    error: connectionErrors,
  }),
  deleteConnection("disconnect", "/api/connections/:id", {
    params: { id: Schema.String.check(Schema.isMaxLength(64)) },
    query: {
      deleteHistory: Schema.optional(Schema.Literals(["true", "false"])),
    },
    success: DisconnectResult,
    error: connectionErrors,
  }),
);

export const Api = HttpApi.make("spotistats")
  .add(AccountGroup)
  .add(MergeGroup)
  .add(ConfigGroup)
  .add(ProfileGroup)
  .add(SessionGroup)
  .add(StatsGroup)
  .add(ConnectionsGroup)
  .add(JobGroup)
  .add(ImportGroup)
  .add(TransferGroup)
  .add(BackupGroup);

export type Api = typeof Api;
