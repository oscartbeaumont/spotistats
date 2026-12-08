/**
 * The shared music-service model (ARCHITECTURE §6.1).
 *
 * T06 needs the play shape before T10's service abstraction exists. This is
 * deliberately the minimal subset the UserStore consumes: T10 owns the full
 * `MusicService` contract and should extend this module rather than define a
 * second, drifting copy of these types.
 */

/** The streaming services Spotistats can hold history from. */
export const serviceIds = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
] as const;

export type ServiceId = (typeof serviceIds)[number];

/**
 * Where a play came from. Services report their own history; the `file:`
 * variants are uploaded exports, which are the only exact history Apple and
 * YouTube provide (ARCHITECTURE §7.4). A file play is a different source from
 * the API play of the same service, so the two may dedupe against each other.
 */
export const playSources = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
  "file:spotify-extended",
  "file:apple-activity",
  "file:youtube-takeout",
  "file:archive",
  "file:csv",
] as const;

export type PlaySource = (typeof playSources)[number];

/** Whether a play's timestamp is the source's own or an estimate. */
export type PlayPrecision = "exact" | "approx";

/** A track as one service identifies it. */
export interface TrackRef {
  readonly service: ServiceId;
  readonly id: string;
  readonly isrc?: string | null;
  readonly title: string;
  readonly artists: readonly string[];
  readonly album?: string | null;
  readonly durationMs?: number | null;
  readonly imageUrl?: string | null;
  readonly url?: string | null;
}

/** One listen as a service (or an uploaded export) reports it. */
export interface HistoryPlay {
  readonly track: TrackRef;
  /** The source's own timestamp; see the UserStore's start-time normalisation. */
  readonly playedAtMs: number;
  readonly msPlayed?: number | null;
  readonly precision: PlayPrecision;
  /** Stable per-source id, or a hash the caller derives from the fields. */
  readonly sourcePlayId: string;
}

/** Narrows an arbitrary string to a known service. */
export const isServiceId = (value: string | null): value is ServiceId =>
  value !== null && (serviceIds as readonly string[]).includes(value);
