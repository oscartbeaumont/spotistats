import { normalise } from "~/lib/matching";

import type { HistoryPlay, PlayPrecision, TrackRef } from "../services/model";
import type { PlaySource } from "../services/model";
import { isServiceId } from "../services/model";
import { isDeleted } from "./query";
import type { Sql } from "./sql";

/**
 * Writing plays, resolving their tracks and merging duplicate listens.
 *
 * The rules are ARCHITECTURE §4: resolve a track by the service's own id, then
 * ISRC, then the normalised artist and title; store the play's start time; and
 * keep one canonical play when two sources report the same listen.
 */

export interface IngestBatch {
  readonly source: PlaySource;
  readonly plays: readonly HistoryPlay[];
  /**
   * What each play's `playedAtMs` means.
   *
   * Sources report either when a track finished (Spotify's API and extended
   * history) or when it started (Last.fm and the file formats). The default
   * "end" runs `startOfPlay`; a copy that already reads stored start times
   * passes "start" so the shift is not applied twice (an account merge).
   */
  readonly timestamps?: "start" | "end";
}

export interface IngestResult {
  readonly inserted: number;
  readonly duplicates: number;
  readonly skipped: number;
}

type TrackRow = {
  id: number;
  durationMs: number | null;
  isrc: string | null;
};

type IdRow = {
  id: number;
};

type MatchRow = {
  id: number;
  precision: string;
};

type ExistingIdRow = {
  id: number;
};

/**
 * The shortest gap at which two sources are reporting different listens rather
 * than the same one. Long tracks get a wider window because their start-time
 * estimates drift further.
 */
const dedupeWindowMs = (durationMs: number | null): number =>
  Math.max(180_000, (durationMs ?? 0) + 120_000);

/**
 * Converts a source's timestamp to when the track started.
 *
 * Spotify's API reports when a track finished. Its extended history reports
 * `ts` at the end too, and there `ms_played` is the closer measure of how long
 * the listen lasted than the catalog duration. Last.fm and file formats whose
 * timestamp already means the start are left alone.
 *
 * Only called for batches whose timestamps are ends: a caller that already has
 * starts (the merge's copy of stored rows) must not shift them again.
 */
const startOfPlay = (
  source: PlaySource,
  play: HistoryPlay,
  durationMs: number | null,
): number => {
  if (source === "spotify") {
    return play.playedAtMs - (durationMs ?? 0);
  }

  if (source === "file:spotify-extended") {
    const elapsed = play.msPlayed ?? durationMs;
    return play.playedAtMs - (elapsed ?? 0);
  }

  return play.playedAtMs;
};

/** Fails loudly on a broken invariant rather than silently writing a bad row. */
const required = <Row>(row: Row | undefined): Row => {
  if (row === undefined) {
    throw new Error("UserStore expected a row and got none");
  }

  return row;
};

const addArtistRows = (sql: Sql, trackId: number, artists: readonly string[]) => {
  artists.forEach((name, position) => {
    sql.exec(
      "insert into track_artists (track_id, position, name) values (?, ?, ?)",
      trackId,
      position,
      name,
    );
  });
};

/**
 * Fills a track's duration and ISRC the first time a source that knows them
 * resolves the record. Stats and the dedupe window need the duration, and a
 * later track can only resolve by ISRC if the row kept it; a track first seen
 * via Last.fm or a file import would otherwise stay anonymous forever.
 */
const fillTrack = (sql: Sql, track: TrackRow, ref: TrackRef): TrackRow => {
  const durationMs = track.durationMs ?? ref.durationMs ?? null;
  const isrc = track.isrc ?? ref.isrc ?? null;

  if (durationMs !== track.durationMs) {
    sql.exec("update tracks set duration_ms = ? where id = ?", durationMs, track.id);
  }

  if (isrc !== track.isrc) {
    sql.exec("update tracks set isrc = ? where id = ?", isrc, track.id);
  }

  return { id: track.id, durationMs, isrc };
};

/**
 * Records the artist refs a provider reported, keyed by the provider's own id.
 *
 * The rows are account-wide rather than track-scoped on purpose: stats groups
 * by artist name, and the same artist appears on many tracks. An upsert keeps
 * re-ingesting idempotent, and `coalesce` lets a later, richer report (say a
 * Spotify play after a file import) fill in a URL or image that was missing
 * without a blank value ever overwriting a good one.
 */
const addArtistSources = (sql: Sql, track: TrackRef) => {
  for (const artist of track.artistRefs ?? []) {
    if (!isServiceId(artist.service) || artist.id.trim() === "") continue;

    sql.exec(
      `insert into artist_sources (name, service, external_id, url, image_url, musicbrainz_id)
       values (?, ?, ?, ?, ?, ?)
       on conflict(service, external_id) do update set
         name = excluded.name,
         url = coalesce(excluded.url, artist_sources.url),
         image_url = coalesce(excluded.image_url, artist_sources.image_url),
         musicbrainz_id = coalesce(excluded.musicbrainz_id, artist_sources.musicbrainz_id)`,
      artist.name,
      artist.service,
      artist.id,
      artist.url ?? null,
      artist.imageUrl ?? null,
      artist.musicbrainzId ?? null,
    );
  }
};

const addSourceRow = (sql: Sql, trackId: number, track: TrackRef) => {
  sql.exec(
    `insert or ignore into track_sources (track_id, service, external_id, url)
     values (?, ?, ?, ?)`,
    trackId,
    track.service,
    track.id,
    track.url ?? null,
  );
};

const createTrack = (sql: Sql, track: TrackRef, normKey: string): TrackRow => {
  const id = required(
    sql.exec<IdRow>(
      `insert into tracks (norm_key, title, artists, album, duration_ms, isrc, image_url)
       values (?, ?, ?, ?, ?, ?, ?)
       returning id`,
      normKey,
      track.title,
      JSON.stringify(track.artists),
      track.album ?? null,
      track.durationMs ?? null,
      track.isrc ?? null,
      track.imageUrl ?? null,
    )[0],
  ).id;

  addArtistRows(sql, id, track.artists);
  addSourceRow(sql, id, track);

  return { id, durationMs: track.durationMs ?? null, isrc: track.isrc ?? null };
};

/**
 * Whether two refs describe different recordings despite sharing artist and
 * title: a remaster, a live version or a cover with identical credits.
 *
 * ISRC is authoritative when both sides have one. Durations are the fallback
 * for sources that expose no ISRC; a difference the length of an intro or a
 * verse is not the same recording, while a second of metadata rounding is.
 */
const isDifferentRecording = (incoming: TrackRef, existing: TrackRow): boolean => {
  const isrcConflict =
    incoming.isrc !== undefined &&
    incoming.isrc !== null &&
    existing.isrc !== null &&
    incoming.isrc !== existing.isrc;

  const durationConflict =
    incoming.durationMs !== undefined &&
    incoming.durationMs !== null &&
    existing.durationMs !== null &&
    Math.abs(incoming.durationMs - existing.durationMs) > 10_000;

  return isrcConflict || durationConflict;
};

/**
 * A norm key for a recording the fallback deliberately did not merge into.
 *
 * `norm_key` is unique because artist and title normally identify one
 * recording. When ISRCs or durations prove otherwise, the row still needs a key
 * of its own: the discriminator keeps the original lookup (plain artist|title)
 * pointing at the first recording, which is what an ISRC-less source should
 * match, while the new row resolves by its own source id or ISRC.
 */
const recordingNormKey = (sql: Sql, base: string, track: TrackRef): string => {
  const discriminator =
    track.isrc !== undefined && track.isrc !== null
      ? `isrc:${track.isrc}`
      : track.durationMs !== undefined && track.durationMs !== null
        ? `ms:${track.durationMs}`
        : "other";
  const prefix = `${base}|${discriminator}`;
  let key = prefix;
  let suffix = 1;

  while (
    sql.exec<ExistingIdRow>("select id from tracks where norm_key = ? limit 1", key)
      .length > 0
  ) {
    key = `${prefix}|${suffix}`;
    suffix += 1;
  }

  return key;
};

/**
 * Finds the track a play belongs to, creating it when no service has seen it.
 *
 * Order matters: a service's own id is exact, ISRC is the strongest shared
 * identifier, and the normalised artist and title are the fallback for
 * services that expose neither. The fallback is not trusted when both sides
 * carry evidence that they are different recordings.
 */
const resolveTrack = (sql: Sql, track: TrackRef): TrackRow => {
  const bySource = sql.exec<TrackRow>(
    `select t.id as id, t.duration_ms as durationMs, t.isrc as isrc
     from track_sources s
     inner join tracks t on t.id = s.track_id
     where s.service = ? and s.external_id = ?
     limit 1`,
    track.service,
    track.id,
  )[0];

  if (bySource !== undefined) return fillTrack(sql, bySource, track);

  if (track.isrc !== undefined && track.isrc !== null) {
    const byIsrc = sql.exec<TrackRow>(
      "select id, duration_ms as durationMs, isrc from tracks where isrc = ? limit 1",
      track.isrc,
    )[0];

    if (byIsrc !== undefined) {
      addSourceRow(sql, byIsrc.id, track);
      return fillTrack(sql, byIsrc, track);
    }
  }

  const normKey = `${normalise(track.artists[0] ?? "")}|${normalise(track.title)}`;
  // `normKey` is punctuation-free, so the `|` discriminator cannot collide
  // with artist or title text. Reading the discriminated siblings too means a
  // second source for the same alternate recording joins the row the first
  // source created instead of adding another copy of it.
  //
  // The siblings are matched as a range rather than with `like '<key>|%'`:
  // Durable Object SQLite caps LIKE patterns at 50 bytes, so a long artist and
  // title failed the whole batch. Under binary collation every key starting
  // with `<key>|` sorts at or after it and before `<key>}` ('}' follows '|'),
  // which is exactly the prefix match, and it can use the unique index.
  const candidates = sql.exec<TrackRow>(
    `select id, duration_ms as durationMs, isrc
     from tracks
     where norm_key = ? or (norm_key >= ? and norm_key < ?)
     order by case when norm_key = ? then 0 else 1 end, id asc`,
    normKey,
    `${normKey}|`,
    `${normKey}}`,
    normKey,
  );
  const byKey = candidates.find((row) => !isDifferentRecording(track, row));

  if (byKey !== undefined) {
    addSourceRow(sql, byKey.id, track);
    return fillTrack(sql, byKey, track);
  }

  return createTrack(
    sql,
    track,
    candidates.length === 0 ? normKey : recordingNormKey(sql, normKey, track),
  );
};

const insertPlay = (
  sql: Sql,
  values: {
    readonly trackId: number;
    readonly playedAtMs: number;
    readonly msPlayed: number | null;
    readonly source: PlaySource;
    readonly sourcePlayId: string;
    readonly precision: PlayPrecision;
    readonly duplicateOf: number | null;
  },
): number =>
  required(
    sql.exec<IdRow>(
      `insert into plays
         (track_id, played_at_ms, ms_played, source, source_play_id, precision, duplicate_of)
       values (?, ?, ?, ?, ?, ?, ?)
       returning id`,
      values.trackId,
      values.playedAtMs,
      values.msPlayed,
      values.source,
      values.sourcePlayId,
      values.precision,
      values.duplicateOf,
    )[0],
  ).id;

/**
 * A canonical play of the same track from another source, close enough in time
 * that both sources saw one listen. Plays from the same source never match:
 * repeated listening is real.
 *
 * A canonical that already has a duplicate from the incoming source is skipped
 * too. Otherwise a genuine repeat listen from that source would attach to the
 * canonical as a second duplicate and disappear from stats: two plays from one
 * source must never be merged through a play from another.
 */
const findDuplicate = (
  sql: Sql,
  trackId: number,
  source: PlaySource,
  playedAtMs: number,
  windowMs: number,
): MatchRow | undefined =>
  sql.exec<MatchRow>(
    `select id, precision
     from plays
     where track_id = ?
       and duplicate_of is null
       and source <> ?
       and not exists (
         select 1 from plays d where d.duplicate_of = plays.id and d.source = ?
       )
       and played_at_ms between ? and ?
     order by abs(played_at_ms - ?) asc, id asc
     limit 1`,
    trackId,
    source,
    source,
    playedAtMs - windowMs,
    playedAtMs + windowMs,
    playedAtMs,
  )[0];

/**
 * Writes a batch of plays and returns how they landed.
 *
 * `skipped` is a play the store already has (same source and source id), so
 * re-running an import or a workflow step inserts nothing. `duplicates` counts
 * new rows stored as duplicates; a promotion of an approximate play to an
 * exact one counts as an insert.
 *
 * A deleted account's store refuses every write. The tombstone is set by
 * `deleteAll` once storage is wiped, so a sync that was already in flight when
 * the account was deleted lands nowhere instead of resurrecting the history.
 */
export const ingestPlays = (sql: Sql, batch: IngestBatch): IngestResult => {
  if (isDeleted(sql)) {
    return { inserted: 0, duplicates: 0, skipped: batch.plays.length };
  }

  return sql.transaction(() => {
    let inserted = 0;
    let duplicates = 0;
    let skipped = 0;

    for (const play of batch.plays) {
      // Enrich even a play this store already has: a re-import can supply the
      // artist refs a previous file did not carry.
      addArtistSources(sql, play.track);

      const seen = sql.exec<IdRow>(
        "select id from plays where source = ? and source_play_id = ? limit 1",
        batch.source,
        play.sourcePlayId,
      );

      if (seen.length > 0) {
        skipped += 1;
        continue;
      }

      const track = resolveTrack(sql, play.track);
      // The stored row may predate the duration: trust whichever source knows.
      const durationMs = track.durationMs ?? play.track.durationMs ?? null;
      const playedAtMs =
        batch.timestamps === "start"
          ? play.playedAtMs
          : startOfPlay(batch.source, play, durationMs);
      const match = findDuplicate(
        sql,
        track.id,
        batch.source,
        playedAtMs,
        dedupeWindowMs(durationMs),
      );

      const base = {
        trackId: track.id,
        playedAtMs,
        msPlayed: play.msPlayed ?? null,
        source: batch.source,
        sourcePlayId: play.sourcePlayId,
        precision: play.precision,
      };

      if (match === undefined) {
        insertPlay(sql, { ...base, duplicateOf: null });
        inserted += 1;
        continue;
      }

      // An exact play replaces an approximate canonical: the exact timestamp
      // is what the rest of the store should be keyed on. Otherwise the new
      // play is another report of the same listen.
      if (play.precision === "exact" && match.precision !== "exact") {
        const id = insertPlay(sql, { ...base, duplicateOf: null });
        // Every report that pointed at the approximate canonical now points at
        // the exact one, so no play is left shadowing a row that is itself a
        // duplicate.
        sql.exec("update plays set duplicate_of = ? where duplicate_of = ?", id, match.id);
        sql.exec("update plays set duplicate_of = ? where id = ?", id, match.id);
        inserted += 1;
        continue;
      }

      insertPlay(sql, { ...base, duplicateOf: match.id });
      duplicates += 1;
    }

    return { inserted, duplicates, skipped };
  });
};
