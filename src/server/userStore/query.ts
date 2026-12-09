import type {
  PlayPrecision,
  PlaySource,
  ServiceId,
} from "../services/model";
import { isServiceId } from "../services/model";
import type { Sql } from "./sql";

/**
 * Reading plays back out of the store: pages for export, cheap totals, and the
 * few most recent listens. Stats aggregations live in T07's `stats.ts`.
 */

/** One track as an export needs it: what it is and how its source ids it. */
export interface ExportedTrack {
  readonly service: ServiceId;
  readonly id: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly album: string | null;
  readonly durationMs: number | null;
  readonly isrc: string | null;
  readonly imageUrl: string | null;
  readonly url: string | null;
}

export interface ExportedPlay {
  readonly track: ExportedTrack;
  readonly source: PlaySource;
  readonly sourcePlayId: string;
  readonly playedAtMs: number;
  readonly msPlayed: number | null;
  readonly precision: PlayPrecision;
}

export interface ExportPage {
  readonly rows: readonly ExportedPlay[];
  readonly nextCursor: number | null;
}

export interface SourceCount {
  readonly source: PlaySource;
  /** Every row from this source, duplicates included. */
  readonly plays: number;
  /** Canonical plays' track durations, so the migration can verify one source. */
  readonly listeningMs: number;
}

export interface Counts {
  /** Every row, duplicates included. */
  readonly plays: number;
  /** Plays that count as listens, which is what stats use. */
  readonly canonicalPlays: number;
  /**
   * The canonical plays' track durations, without a time window: an
   * `insights` read would cap the total at "now" and miss a clock-skewed row.
   */
  readonly listeningMs: number;
  readonly tracks: number;
  readonly firstPlayedAtMs: number | null;
  readonly lastPlayedAtMs: number | null;
  readonly bySource: readonly SourceCount[];
}

export interface RecentPlay {
  readonly playedAtMs: number;
  readonly source: PlaySource;
  readonly precision: PlayPrecision;
  readonly title: string;
  readonly artists: readonly string[];
  readonly album: string | null;
  readonly durationMs: number | null;
  readonly imageUrl: string | null;
  readonly url: string | null;
}

/** One provider's id for a track the store has already linked. */
export interface StoredTrackRef {
  readonly service: ServiceId;
  readonly id: string;
  readonly url: string | null;
}

/**
 * What the store knows about a track under one provider id.
 *
 * A transfer can ask with a source ref that arrived without an ISRC (a
 * YouTube, SoundCloud or Last.fm playlist, for example) and still reuse the
 * recording and target ids earlier syncs linked. The refs include the lookup
 * ref itself, so the caller can see every service that knows the track.
 */
export interface StoredTrackLinks {
  readonly isrc: string | null;
  readonly refs: readonly StoredTrackRef[];
}

type CountRow = {
  plays: number;
  canonicalPlays: number;
  listeningMs: number;
  firstPlayedAtMs: number | null;
  lastPlayedAtMs: number | null;
};

type TrackCountRow = {
  tracks: number;
};

type SourceCountRow = {
  source: string;
  plays: number;
  listeningMs: number;
};

type ExportRow = {
  id: number;
  source: string;
  sourcePlayId: string;
  playedAtMs: number;
  msPlayed: number | null;
  precision: string;
  title: string;
  artists: string;
  album: string | null;
  durationMs: number | null;
  isrc: string | null;
  imageUrl: string | null;
  trackUrl: string | null;
  service: string | null;
  externalId: string | null;
};

type RecentRow = {
  playedAtMs: number;
  source: string;
  precision: string;
  title: string;
  artists: string;
  album: string | null;
  durationMs: number | null;
  imageUrl: string | null;
  url: string | null;
};

const clampLimit = (value: number, maximum: number): number =>
  Math.min(Math.max(Math.trunc(value), 1), maximum);

/** Artists are stored as JSON because SQLite has no array type. */
export const parseArtists = (value: string): readonly string[] => {
  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed)
      ? parsed.filter((artist): artist is string => typeof artist === "string")
      : [];
  } catch {
    return [];
  }
};

/** Falls back to the play's own service when a track has no source mapping. */
const trackService = (row: ExportRow): ServiceId => {
  if (isServiceId(row.service)) return row.service;
  if (isServiceId(row.source)) return row.source;

  return "spotify";
};

export interface ExportOptions {
  /**
   * Include rows another play shadows.
   *
   * An account merge copies every play, not just the canonical ones, so that
   * deleting a source in the survivor can re-promote what it shadowed
   * (ARCHITECTURE §4). A user-facing export keeps the canonical-only view.
   */
  readonly includeDuplicates?: boolean;
}

/**
 * Pages plays in insertion order.
 *
 * A numeric cursor is the last id returned, so a caller that resumes after a
 * workflow step or a closed tab never skips or repeats a row. Canonical plays
 * only unless `includeDuplicates` asks for every row; the cursor pages by
 * `p.id` either way.
 */
export const exportPlays = (
  sql: Sql,
  cursor: number | null,
  limit: number,
  options: ExportOptions = {},
): ExportPage => {
  const pageSize = clampLimit(limit, 5_000);
  const after = Math.max(Math.trunc(cursor ?? 0), 0);
  const canonicalOnly =
    options.includeDuplicates === true ? "" : "and p.duplicate_of is null";

  const rows = sql.exec<ExportRow>(
    `select
       p.id as id,
       p.source as source,
       p.source_play_id as sourcePlayId,
       p.played_at_ms as playedAtMs,
       p.ms_played as msPlayed,
       p.precision as precision,
       t.title as title,
       t.artists as artists,
       t.album as album,
       t.duration_ms as durationMs,
       t.isrc as isrc,
       t.image_url as imageUrl,
       ts.url as trackUrl,
       ts.service as service,
       ts.external_id as externalId
     from plays p
     inner join tracks t on t.id = p.track_id
     left join track_sources ts
       on ts.track_id = t.id
       and ts.service = coalesce(
         (select s.service from track_sources s
          where s.track_id = t.id and s.service = p.source limit 1),
         (select min(s.service) from track_sources s where s.track_id = t.id)
       )
     where p.id > ? ${canonicalOnly}
     order by p.id asc
     limit ?`,
    after,
    pageSize + 1,
  );

  const hasMore = rows.length > pageSize;
  const page = hasMore ? rows.slice(0, pageSize) : rows;
  const last = page.at(-1);

  return {
    rows: page.map((row) => ({
      track: {
        service: trackService(row),
        id: row.externalId ?? "",
        title: row.title,
        artists: parseArtists(row.artists),
        album: row.album,
        durationMs: row.durationMs,
        isrc: row.isrc,
        imageUrl: row.imageUrl,
        url: row.trackUrl,
      },
      source: row.source as PlaySource,
      sourcePlayId: row.sourcePlayId,
      playedAtMs: row.playedAtMs,
      msPlayed: row.msPlayed,
      precision: row.precision as PlayPrecision,
    })),
    nextCursor: hasMore && last !== undefined ? last.id : null,
  };
};

/** Totals and per-source counts for verification and the library's summary. */
export const counts = (sql: Sql): Counts => {
  const totals = sql.exec<CountRow>(
    `select
       count(*) as plays,
       coalesce(sum(case when p.duplicate_of is null then 1 else 0 end), 0) as canonicalPlays,
       coalesce(sum(case when p.duplicate_of is null then t.duration_ms end), 0) as listeningMs,
       min(case when p.duplicate_of is null then p.played_at_ms end) as firstPlayedAtMs,
       max(case when p.duplicate_of is null then p.played_at_ms end) as lastPlayedAtMs
     from plays p
     left join tracks t on t.id = p.track_id`,
  )[0];

  const trackCount = sql.exec<TrackCountRow>("select count(*) as tracks from tracks")[0];

  return {
    plays: totals?.plays ?? 0,
    canonicalPlays: totals?.canonicalPlays ?? 0,
    listeningMs: totals?.listeningMs ?? 0,
    tracks: trackCount?.tracks ?? 0,
    firstPlayedAtMs: totals?.firstPlayedAtMs ?? null,
    lastPlayedAtMs: totals?.lastPlayedAtMs ?? null,
    bySource: sql
      .exec<SourceCountRow>(
        `select
           p.source as source,
           count(*) as plays,
           coalesce(sum(case when p.duplicate_of is null then t.duration_ms end), 0) as listeningMs
         from plays p
         left join tracks t on t.id = p.track_id
         group by p.source
         order by p.source asc`,
      )
      .map((row) => ({
        source: row.source as PlaySource,
        plays: row.plays,
        listeningMs: row.listeningMs,
      })),
  };
};

/** The most recent canonical plays, newest first. */
export const recent = (sql: Sql, limit: number): readonly RecentPlay[] =>
  sql
    .exec<RecentRow>(
      `select
         p.played_at_ms as playedAtMs,
         p.source as source,
         p.precision as precision,
         t.title as title,
         t.artists as artists,
         t.album as album,
         t.duration_ms as durationMs,
         t.image_url as imageUrl,
         ts.url as url
       from plays p
       inner join tracks t on t.id = p.track_id
       left join track_sources ts
         on ts.track_id = t.id
         and ts.service = coalesce(
           (select s.service from track_sources s
            where s.track_id = t.id and s.service = p.source limit 1),
           (select min(s.service) from track_sources s where s.track_id = t.id)
         )
       where p.duplicate_of is null
       order by p.played_at_ms desc, p.id desc
       limit ?`,
      clampLimit(limit, 100),
    )
    .map((row) => ({
      playedAtMs: row.playedAtMs,
      source: row.source as PlaySource,
      precision: row.precision as PlayPrecision,
      title: row.title,
      artists: parseArtists(row.artists),
      album: row.album,
      durationMs: row.durationMs,
      imageUrl: row.imageUrl,
      url: row.url,
    }));

type StoredTrackRefRow = {
  isrc: string | null;
  service: string;
  externalId: string;
  url: string | null;
};

/**
 * The canonical ISRC and every provider ref for a source track, or null when
 * the store has never seen that provider id.
 *
 * One query joins the lookup ref to its track and back out to every ref of the
 * same track, so a transfer gets the whole cross-reference in one round trip.
 * Read-only by construction: it never creates a track or a source row.
 */
export const storedTrackLinks = (
  sql: Sql,
  service: ServiceId,
  externalId: string,
): StoredTrackLinks | null => {
  const rows = sql.exec<StoredTrackRefRow>(
    `select
       t.isrc as isrc,
       ref.service as service,
       ref.external_id as externalId,
       ref.url as url
     from track_sources source
     inner join tracks t on t.id = source.track_id
     inner join track_sources ref on ref.track_id = t.id
     where source.service = ? and source.external_id = ?
     order by ref.service asc, ref.external_id asc`,
    service,
    externalId,
  );
  const first = rows[0];

  if (first === undefined) return null;

  return {
    isrc: first.isrc,
    refs: rows.map((row) => ({
      // SAFETY: every write path stores a TrackRef service, which the schema
      // has already narrowed to ServiceId.
      service: row.service as ServiceId,
      id: row.externalId,
      url: row.url,
    })),
  };
};

/** Writes one metadata value, replacing any previous one. */
export const writeMeta = (sql: Sql, key: string, value: string): void => {
  sql.exec(
    `insert into meta (key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`,
    key,
    value,
  );
};

/** Stores the IANA zone stats group local days and hours by. */
export const setTimezone = (sql: Sql, timezone: string): void => {
  writeMeta(sql, "timezone", timezone);
};

/** Reads a metadata value, for the migration and for T07's timezone lookups. */
export const readMeta = (sql: Sql, key: string): string | null =>
  sql.exec<{ value: string }>("select value from meta where key = ?", key)[0]?.value ?? null;

/**
 * The account-deletion tombstone.
 *
 * `deleteAll` wipes the store and then writes this, so every later write can
 * tell "the user has no history yet" from "this store was deleted" and refuse
 * the second. Keeping it in `meta` means it survives the storage wipe that
 * precedes it and is read by the same code on both drivers.
 */
export const deletedAtKey = "deleted_at";

/** When the account's history was deleted, or null while it is live. */
export const deletedAt = (sql: Sql): number | null => {
  const value = readMeta(sql, deletedAtKey);

  return value === null ? null : Number(value);
};

/** True once `deleteAll` has run; write RPCs must then do nothing. */
export const isDeleted = (sql: Sql): boolean => deletedAt(sql) !== null;

/** Records the tombstone after the store has been wiped and re-migrated. */
export const markDeleted = (sql: Sql, at: number): void => {
  writeMeta(sql, deletedAtKey, String(at));
};
