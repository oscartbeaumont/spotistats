import { ServiceId } from "~/api";

/**
 * The per-service limits from ARCHITECTURE §6.4.
 *
 * These are starting points, not contracts: they are here so the numbers have
 * one home and tuning them is a one-line change. Every value is per instance,
 * and there is one instance per service.
 */

export interface ServiceLimit {
  /** Sustained request rate the bucket refills at. */
  readonly requestsPerSecond: number;
  /**
   * How many requests may be spent at once after an idle period. Twice the
   * sustained rate lets a page fetch its first few calls together without
   * letting a bulk job run far ahead of the upstream's allowance.
   */
  readonly burst: number;
  /** Unit budget per Pacific day, for services that meter units. */
  readonly dailyUnits: number | null;
  /** Units only `interactive` calls may spend, so a page never starves. */
  readonly interactiveReserveUnits: number;
}

export const SERVICE_LIMITS: Record<ServiceId, ServiceLimit> = {
  spotify: {
    requestsPerSecond: 8,
    burst: 16,
    dailyUnits: null,
    interactiveReserveUnits: 0,
  },
  "apple-music": {
    requestsPerSecond: 10,
    burst: 20,
    dailyUnits: null,
    interactiveReserveUnits: 0,
  },
  "youtube-music": {
    requestsPerSecond: 5,
    burst: 10,
    dailyUnits: 10_000,
    interactiveReserveUnits: 1_000,
  },
  lastfm: {
    requestsPerSecond: 4,
    burst: 8,
    dailyUnits: null,
    interactiveReserveUnits: 0,
  },
  soundcloud: {
    requestsPerSecond: 5,
    burst: 10,
    dailyUnits: null,
    interactiveReserveUnits: 0,
  },
};

/**
 * What each YouTube Data API call costs against the daily quota
 * (ARCHITECTURE §6.4). List calls are cheap but not free, so they have their
 * own entry instead of defaulting to zero.
 */
export const YOUTUBE_UNIT_COSTS = {
  "search.list": 100,
  "playlistItems.insert": 50,
  "playlists.insert": 50,
  "videos.rate": 50,
  "subscriptions.insert": 50,
  "*.list": 1,
} as const;

export type YoutubeCall = keyof typeof YOUTUBE_UNIT_COSTS;

/** The quota cost of one YouTube call. */
export const youtubeCost = (call: YoutubeCall): number => YOUTUBE_UNIT_COSTS[call];

/**
 * A 429 only pauses the service for a bounded time. A provider that asks for a
 * day is better retried again later than trusted to park every caller for one
 * day; the next 429 simply extends the pause.
 */
export const MAX_PAUSE_MS = 15 * 60 * 1000;

/** Whether an id names a service this limiter knows. */
export const isServiceId = (value: string): value is ServiceId =>
  ServiceId.literals.some((service) => service === value);