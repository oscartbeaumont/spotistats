import type {
  ListeningInsights,
  PublicSummary,
  PublicSummaryPeriod,
  ServiceId,
  StatsRange,
  TopPage,
  WeeklyHistory,
  WeeklyInsights,
} from "~/api";
import {
  DAY_MS,
  computeStreaks,
  dayKeysBetween,
  monthKeysBetween,
  shiftMonth,
} from "~/lib/insights";
import { externalHref } from "~/lib/url";
import { isoDayFromNumber, isoDayNumber, startOfWeek } from "~/lib/weeks";

import { isServiceId } from "../services/model";
import { parseArtists } from "./query";
import type { Sql, SqlValue } from "./sql";

/**
 * Stats over one account's plays: the queries that used to run against the
 * global D1 database now run beside the data (ARCHITECTURE §4 → Stats
 * queries).
 *
 * Two things change with the port. Duplicate reports of one listen are filtered
 * out (`duplicate_of is null`), and local days, hours and weeks come from the
 * account's IANA zone instead of a fixed UTC offset. SQLite has no IANA zone
 * database, so the range is split into segments where the zone's offset is
 * constant and each segment groups with a literal minute offset. That keeps the
 * grouping in SQLite (bounded rows) while staying exact across DST boundaries,
 * including half-hour zones.
 */

/* -------------------------------------------------------------------------- */
/* Timezones                                                                  */
/* -------------------------------------------------------------------------- */

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

/** Formats one timestamp's wall-clock parts in a zone; cached per zone. */
const zoneFormatter = (timezone: string): Intl.DateTimeFormat => {
  const cached = zoneFormatters.get(timezone);

  if (cached !== undefined) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  zoneFormatters.set(timezone, formatter);

  return formatter;
};

/**
 * The zone to group by. A stored value `Intl` does not know (an old client, a
 * hand-edited profile) falls back to UTC rather than failing every stats read.
 */
const usableZone = (timezone: string): string => {
  try {
    zoneFormatter(timezone);
    return timezone;
  } catch {
    return "UTC";
  }
};

const pad = (value: number): string => String(value).padStart(2, "0");

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const wallClock = (zone: string, ms: number): WallClock => {
  const parts = zoneFormatter(zone).formatToParts(new Date(ms));
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);

  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
};

/** Minutes east of UTC for `zone` at `ms`. */
export const zoneOffsetMinutes = (zone: string, ms: number): number => {
  const clock = wallClock(zone, ms);
  const asUtc = Date.UTC(
    clock.year,
    clock.month - 1,
    clock.day,
    clock.hour,
    clock.minute,
    clock.second,
  );

  // Timestamps carry milliseconds; the wall clock does not.
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
};

/** The local `YYYY-MM-DD` day a UTC timestamp falls on in `zone`. */
export const localDayKey = (zone: string, ms: number): string => {
  const clock = wallClock(zone, ms);

  return `${clock.year}-${pad(clock.month)}-${pad(clock.day)}`;
};

/** The first instant of the local day containing `ms`. */
export const startOfLocalDay = (zone: string, ms: number): number => {
  const offset = zoneOffsetMinutes(zone, ms) * 60_000;
  const localMidnight = Math.floor((ms + offset) / DAY_MS) * DAY_MS;
  const guess = localMidnight - offset;
  const correction = zoneOffsetMinutes(zone, guess) * 60_000;

  // A zone that moves its clocks at midnight has a different offset at the
  // candidate; one correction lands on the real start of the day.
  return correction === offset ? guess : localMidnight - correction;
};

/** The first instant of a local `YYYY-MM-DD` day, or null for a fake day. */
export const startOfLocalDayKey = (zone: string, day: string): number | null => {
  const dayNumber = isoDayNumber(day);

  if (dayNumber === null) return null;

  const utcMidnight = dayNumber * DAY_MS;
  const guess = utcMidnight - zoneOffsetMinutes(zone, utcMidnight) * 60_000;

  return utcMidnight - zoneOffsetMinutes(zone, guess) * 60_000;
};

/** A stretch of time over which a zone's UTC offset does not change. */
export interface ZoneSegment {
  readonly startMs: number;
  /** Exclusive. */
  readonly endMs: number;
  readonly offsetMinutes: number;
}

/** The first millisecond in `(low, high]` whose offset is no longer `lowOffset`. */
const firstInstantWithOffset = (
  zone: string,
  low: number,
  high: number,
  lowOffset: number,
): number => {
  let start = low;
  let end = high;

  while (end - start > 1) {
    const middle = start + Math.floor((end - start) / 2);

    if (zoneOffsetMinutes(zone, middle) === lowOffset) {
      start = middle;
    } else {
      end = middle;
    }
  }

  return end;
};

/**
 * Splits a range where the zone offset changes.
 *
 * Zones move their clocks at most a few times a year, so sampling weekly finds
 * every transition; a binary search then locates the exact instant. Each
 * segment can then group with a constant SQLite modifier, which is exact for
 * every real zone (offsets are whole minutes, and half-hour zones stay whole).
 */
export const zoneSegments = (
  zone: string,
  fromMs: number,
  toMs: number,
): readonly ZoneSegment[] => {
  const step = 7 * DAY_MS;
  const boundaries: number[] = [];
  let sampledAt = fromMs;
  let sampledOffset = zoneOffsetMinutes(zone, fromMs);

  for (
    let at = Math.min(fromMs + step, toMs);
    at > sampledAt;
    at = Math.min(at + step, toMs)
  ) {
    const offset = zoneOffsetMinutes(zone, at);

    if (offset !== sampledOffset) {
      boundaries.push(firstInstantWithOffset(zone, sampledAt, at, sampledOffset));
      sampledOffset = offset;
    }

    sampledAt = at;

    if (at === toMs) break;
  }

  const starts = [fromMs, ...boundaries];

  return starts.map((startMs, index) => ({
    startMs,
    endMs: starts[index + 1] ?? toMs + 1,
    offsetMinutes: zoneOffsetMinutes(zone, startMs),
  }));
};

/* -------------------------------------------------------------------------- */
/* Windows                                                                    */
/* -------------------------------------------------------------------------- */

export interface StatsQuery {
  readonly range: StatsRange;
  /** ISO `YYYY-MM-DD`; only read for `custom`. */
  readonly fromDay: string | null;
  readonly toDay: string | null;
}

interface StatsWindow {
  readonly fromMs: number;
  readonly toMs: number;
}

/**
 * The first instant of the local day `days - 1` days before `now`'s day.
 *
 * Counting whole calendar days from the local key, rather than subtracting
 * `days * 24h`, keeps a seven-day range exactly seven local days across a DST
 * change instead of letting an eighth hour of a day creep in.
 */
const startOfDaysAgo = (zone: string, now: number, days: number): number => {
  const today = isoDayNumber(localDayKey(zone, now));
  const start =
    today === null
      ? null
      : startOfLocalDayKey(zone, isoDayFromNumber(today - (days - 1)));

  return start ?? startOfLocalDay(zone, now);
};

/**
 * Turns a range choice into concrete UTC bounds. Presets start at local
 * midnight so "last 7 days" is exactly seven local calendar days.
 */
export const resolveWindow = (
  zone: string,
  query: StatsQuery,
  now: number,
): StatsWindow => {
  switch (query.range) {
    case "7d":
      return { fromMs: startOfDaysAgo(zone, now, 7), toMs: now };
    case "30d":
      return { fromMs: startOfDaysAgo(zone, now, 30), toMs: now };
    // Six months and a year are 183 and 365 local days including today, the
    // same spans `storyRangeDays` reports; the helper subtracts `days - 1`.
    case "6m":
      return { fromMs: startOfDaysAgo(zone, now, 183), toMs: now };
    case "1y":
      return { fromMs: startOfDaysAgo(zone, now, 365), toMs: now };
    case "all":
      return { fromMs: 0, toMs: now };
    case "custom": {
      const from = query.fromDay === null ? null : startOfLocalDayKey(zone, query.fromDay);
      const toStart =
        query.toDay === null ? null : startOfLocalDayKey(zone, query.toDay);

      const fromMs = Math.max(0, from ?? startOfDaysAgo(zone, now, 30));
      const toMs = Math.min(
        toStart === null ? now : toStart + DAY_MS - 1,
        now,
      );

      return fromMs <= toMs
        ? { fromMs, toMs }
        : { fromMs: Math.max(0, toMs), toMs: Math.min(fromMs, now) };
    }
  }
};

/* -------------------------------------------------------------------------- */
/* SQL helpers                                                                */
/* -------------------------------------------------------------------------- */

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(Math.max(Math.trunc(value), minimum), maximum);

interface SegmentSql {
  readonly prefix: string;
}

/**
 * Writes a computed integer into a query.
 *
 * Segment bounds and offsets are produced here, never by a caller, so they are
 * inlined rather than bound: a Durable Object rejects statements with more than
 * 100 bound parameters, and a decade of DST transitions already needs two
 * segments a year. The check is a guard against a non-integer slipping in, not
 * against untrusted input.
 */
const integerLiteral = (value: number): string => {
  if (!Number.isSafeInteger(value)) {
    throw new Error("Stats expected a safe integer");
  }

  return String(value);
};

const segmentSql = (segments: readonly ZoneSegment[]): SegmentSql => ({
  prefix: `with segments(start_ms, end_ms, offset_minutes) as (values ${segments
    .map(
      (segment) =>
        `(${integerLiteral(segment.startMs)}, ${integerLiteral(
          segment.endMs,
        )}, ${integerLiteral(segment.offsetMinutes)})`,
    )
    .join(", ")})`,
});

/** The segments table's offset as a SQLite date modifier. */
const localTime = "(segments.offset_minutes || ' minutes')";

const segmentJoin =
  "inner join segments on p.played_at_ms >= segments.start_ms and p.played_at_ms < segments.end_ms";

/** Runs a query that joins the zone's segments. */
const querySegments = <Row extends Record<string, SqlValue>>(
  sql: Sql,
  segments: readonly ZoneSegment[],
  query: string,
  params: readonly SqlValue[],
): readonly Row[] =>
  sql.exec<Row>(segmentSql(segments).prefix + query, ...params);

type TotalsRow = {
  listens: number;
  tracks: number;
  listeningMs: number;
  firstPlayedAtMs: number | null;
  lastPlayedAtMs: number | null;
};

type BucketRow = {
  bucket: string;
  listens: number;
};

type TrendRow = {
  bucket: string;
  listens: number;
  listeningMs: number;
};

type ArtistCountRow = {
  artists: number;
};

type TopTrackRow = {
  trackId: string | null;
  service: string | null;
  name: string;
  artists: string;
  imageUrl: string | null;
  externalUrl: string | null;
  isrc: string | null;
  /** A JSON array of `{ service, url }`, unfiltered; see `providerLinks`. */
  links: string | null;
  listens: number;
};

type TopArtistRow = {
  name: string;
  imageUrl: string | null;
  listens: number;
  tracks: number;
  /** A JSON array of `{ service, url }`, unfiltered; see `providerLinks`. */
  links: string | null;
  musicbrainzId: string | null;
};

type CountRow = {
  count: number;
};

type WeeklySummaryRow = {
  weekStart: string;
  listens: number;
  tracks: number;
  listeningMs: number;
  activeDays: number;
};

interface Bounds {
  readonly fromMs: number;
  readonly toMs: number;
}

const bounds = (fromMs: number, toMs: number): Bounds => ({ fromMs, toMs });

const readTotals = (sql: Sql, range: Bounds) =>
  sql.exec<TotalsRow>(
    `select
       count(*) as listens,
       count(distinct p.track_id) as tracks,
       coalesce(sum(t.duration_ms), 0) as listeningMs,
       min(p.played_at_ms) as firstPlayedAtMs,
       max(p.played_at_ms) as lastPlayedAtMs
     from plays p
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?`,
    range.fromMs,
    range.toMs,
  )[0];

const readDays = (
  sql: Sql,
  segments: readonly ZoneSegment[],
  range: Bounds,
): readonly BucketRow[] =>
  querySegments<BucketRow>(
    sql,
    segments,
    `select
       date(p.played_at_ms / 1000, 'unixepoch', ${localTime}) as bucket,
       count(*) as listens
     from plays p
     ${segmentJoin}
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by bucket
     order by bucket asc`,
    [range.fromMs, range.toMs],
  );

const readArtistCount = (sql: Sql, range: Bounds) =>
  sql.exec<ArtistCountRow>(
    `select count(distinct a.name) as artists
     from plays p
     inner join track_artists a on a.track_id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?`,
    range.fromMs,
    range.toMs,
  )[0];

/** The link to use for a track: Spotify first, then the other services. */
const servicePriority = (alias?: string): string => {
  const service = alias === undefined ? "service" : `${alias}.service`;

  return `case ${service}
    when 'spotify' then 0
    when 'apple-music' then 1
    when 'youtube-music' then 2
    when 'soundcloud' then 3
    else 4
  end`;
};

const readTopTracks = (sql: Sql, range: Bounds) =>
  sql.exec<TopTrackRow>(
    `select
       t.title as name,
       t.artists as artists,
       t.image_url as imageUrl,
       (select ts.url from track_sources ts where ts.track_id = p.track_id
          order by ${servicePriority("ts")}, ts.service limit 1) as externalUrl,
       (select ts.external_id from track_sources ts where ts.track_id = p.track_id
          order by ${servicePriority("ts")}, ts.service limit 1) as trackId,
       (select ts.service from track_sources ts where ts.track_id = p.track_id
          order by ${servicePriority("ts")}, ts.service limit 1) as service,
       -- Every provider that has seen this recording, so a row can open the
       -- exact page anywhere instead of falling back to a search.
       (select json_group_array(json_object('service', ts.service, 'url', ts.url))
          from track_sources ts
          where ts.track_id = p.track_id and ts.url is not null) as links,
       t.isrc as isrc,
       count(*) as listens
     from plays p
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by p.track_id
     order by listens desc, t.title asc
     limit 5`,
    range.fromMs,
    range.toMs,
  );

const readTopArtists = (sql: Sql, range: Bounds) =>
  sql.exec<TopArtistRow>(
    `select
       a.name as name,
       -- A stored artist portrait wins; otherwise the most-played artwork
       -- gives the public page a cover without another lookup.
       coalesce(
         (select max(s.image_url) from artist_sources s
          where lower(trim(s.name)) = lower(trim(a.name)) and s.image_url is not null),
         max(t.image_url)
       ) as imageUrl,
       count(*) as listens,
       count(distinct p.track_id) as tracks,
       -- Names come from different providers, so casing and stray whitespace
       -- must not hide a stored artist page from its stats row.
       (select json_group_array(json_object('service', s.service, 'url', s.url))
          from artist_sources s
          where lower(trim(s.name)) = lower(trim(a.name)) and s.url is not null) as links,
       (select max(s.musicbrainz_id)
          from artist_sources s
          where lower(trim(s.name)) = lower(trim(a.name))) as musicbrainzId
     from plays p
     inner join track_artists a on a.track_id = p.track_id
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by a.name
     order by listens desc, name asc
     limit 5`,
    range.fromMs,
    range.toMs,
  );

const readHours = (
  sql: Sql,
  segments: readonly ZoneSegment[],
  range: Bounds,
): readonly BucketRow[] =>
  querySegments<BucketRow>(
    sql,
    segments,
    `select
       strftime('%H', p.played_at_ms / 1000, 'unixepoch', ${localTime}) as bucket,
       count(*) as listens
     from plays p
     ${segmentJoin}
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by bucket`,
    [range.fromMs, range.toMs],
  );

const readWeekdays = (
  sql: Sql,
  segments: readonly ZoneSegment[],
  range: Bounds,
): readonly BucketRow[] =>
  querySegments<BucketRow>(
    sql,
    segments,
    `select
       cast(
         (cast(strftime('%w', p.played_at_ms / 1000, 'unixepoch', ${localTime}) as integer) + 6) % 7
         as text
       ) as bucket,
       count(*) as listens
     from plays p
     ${segmentJoin}
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by bucket`,
    [range.fromMs, range.toMs],
  );

const readTrend = (
  sql: Sql,
  segments: readonly ZoneSegment[],
  range: Bounds,
  unit: "day" | "month",
): readonly TrendRow[] =>
  querySegments<TrendRow>(
    sql,
    segments,
    `select
       ${
         unit === "day"
           ? `date(p.played_at_ms / 1000, 'unixepoch', ${localTime})`
           : `strftime('%Y-%m', p.played_at_ms / 1000, 'unixepoch', ${localTime})`
       } as bucket,
       count(*) as listens,
       coalesce(sum(t.duration_ms), 0) as listeningMs
     from plays p
     ${segmentJoin}
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by bucket`,
    [range.fromMs, range.toMs],
  );

const readOnePlayCount = (sql: Sql, range: Bounds) =>
  sql.exec<CountRow>(
    `select count(*) as count from (
       select p.track_id
       from plays p
       where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
       group by p.track_id
       having count(*) = 1
     )`,
    range.fromMs,
    range.toMs,
  )[0];

/**
 * Tracks whose very first play is inside the range.
 *
 * This is the top page's "new this range": a track played before the window
 * and again inside it is not new. Starting from the tracks heard in the range
 * keeps the read proportional to the range instead of the whole history.
 */
const readNewTracks = (sql: Sql, range: Bounds) =>
  sql.exec<CountRow>(
    `select count(*) as count from (
       select distinct p.track_id
       from plays p
       where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     ) candidate
     where not exists (
       select 1 from plays earlier
       where earlier.track_id = candidate.track_id
         and earlier.duplicate_of is null
         and earlier.played_at_ms < ?
     )`,
    range.fromMs,
    range.toMs,
    range.fromMs,
  )[0];

/** Fills a fixed-size bucket array from SQL rows, ignoring out-of-range keys. */
const bucketCounts = (rows: readonly BucketRow[], size: number): number[] => {
  const counts = Array.from({ length: size }, () => 0);

  for (const row of rows) {
    const bucket = Number(row.bucket);

    if (Number.isInteger(bucket) && bucket >= 0 && bucket < size) {
      counts[bucket] = row.listens;
    }
  }

  return counts;
};

const artistNames = (value: string): string | null => {
  const names = parseArtists(value);

  return names.length === 0 ? null : names.join(", ");
};

/* -------------------------------------------------------------------------- */
/* Insights                                                                   */
/* -------------------------------------------------------------------------- */

interface ListeningRows {
  readonly totals: TotalsRow | undefined;
  readonly days: readonly BucketRow[];
  readonly artistCount: ArtistCountRow | undefined;
  readonly topTracks: readonly TopTrackRow[];
  readonly topArtists: readonly TopArtistRow[];
  readonly hours: readonly BucketRow[];
  readonly weekdays: readonly BucketRow[];
  readonly trend: readonly TrendRow[];
  readonly onePlay: CountRow | undefined;
  readonly newTracks: CountRow | undefined;
}

interface InsightsWindow extends StatsWindow {
  readonly now: number;
  readonly trendUnit: "day" | "month";
}

const zeroTotals = (): TotalsRow => ({
  listens: 0,
  tracks: 0,
  listeningMs: 0,
  firstPlayedAtMs: null,
  lastPlayedAtMs: null,
});

/** The segments covering the plays in a range, not the (possibly huge) range. */
const rangeSegments = (
  zone: string,
  range: Bounds,
  totals: TotalsRow | undefined,
): readonly ZoneSegment[] => {
  const first = totals?.firstPlayedAtMs ?? null;
  const last = totals?.lastPlayedAtMs ?? null;

  if (totals === undefined || totals.listens === 0 || first === null || last === null) {
    // No rows to bucket: one segment is enough and keeps an all-time read cheap.
    return [
      {
        startMs: range.fromMs,
        endMs: Math.max(range.fromMs, range.toMs) + 1,
        offsetMinutes: zoneOffsetMinutes(zone, range.fromMs),
      },
    ];
  }

  return zoneSegments(
    zone,
    Math.max(range.fromMs, first),
    Math.min(range.toMs, last),
  );
};

/**
 * Fills a fixed set of day or month keys from the grouped rows, so a chart can
 * pair two periods by index even when a day had no plays. The keys are the
 * period's own local days/months, in order.
 */
const trendSeries = (
  rows: readonly TrendRow[],
  zone: string,
  window: StatsWindow,
  unit: "day" | "month",
): ReadonlyArray<{ bucket: string; listens: number; listeningMs: number }> => {
  const endDay = localDayKey(zone, window.toMs);
  const endMonth = endDay.slice(0, 7);

  const keys =
    unit === "day"
      ? dayKeysBetween(localDayKey(zone, window.fromMs), endDay)
      : monthKeysBetween(
          window.fromMs === 0
            ? shiftMonth(endMonth, -11)
            : localDayKey(zone, window.fromMs).slice(0, 7),
          endMonth,
          36,
        );

  const counts = new Map(rows.map((row) => [row.bucket, row]));

  return keys.map((bucket) => ({
    bucket,
    listens: counts.get(bucket)?.listens ?? 0,
    listeningMs: counts.get(bucket)?.listeningMs ?? 0,
  }));
};

interface ProviderLink {
  readonly service: ServiceId;
  readonly url: string;
}

/**
 * Links stored for an item (an artist or a track), parsed from the JSON
 * aggregate.
 *
 * SQLite cannot enforce either half of the contract, so a row is only offered
 * when its service is one this build knows and its URL is an absolute http(s)
 * link. The first URL per service wins; the client then keeps only the
 * services the account has actually connected.
 */
const providerLinks = (value: string | null): readonly ProviderLink[] => {
  if (value === null) return [];

  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  const seen = new Set<ServiceId>();
  const links: ProviderLink[] = [];

  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;

    const { service, url } = entry as { service?: unknown; url?: unknown };

    if (typeof service !== "string" || !isServiceId(service)) continue;

    const safe = externalHref(typeof url === "string" ? url : null);

    if (safe === undefined || seen.has(service)) continue;

    seen.add(service);
    links.push({ service, url: safe });
  }

  return links;
};

function buildInsights(
  rows: ListeningRows,
  zone: string,
  window: InsightsWindow,
): ListeningInsights {
  const hours = bucketCounts(rows.hours, 24);
  const weekdays = bucketCounts(rows.weekdays, 7);
  const totals = rows.totals ?? zeroTotals();

  const busiestDay = rows.days.reduce<BucketRow | null>(
    (best, row) => (best === null || row.listens > best.listens ? row : best),
    null,
  );

  const endDay = localDayKey(zone, window.toMs);
  const trend = trendSeries(rows.trend, zone, window, window.trendUnit);

  return {
    generatedAt: window.now,
    totals: {
      listens: totals.listens,
      tracks: totals.tracks,
      artists: rows.artistCount?.artists ?? 0,
      listeningMs: totals.listeningMs,
      activeDays: rows.days.length,
      newTracks: rows.newTracks?.count ?? 0,
      firstPlayedAtMs: totals.firstPlayedAtMs,
      lastPlayedAtMs: totals.lastPlayedAtMs,
    },
    streak: computeStreaks(
      rows.days.map((row) => row.bucket),
      endDay,
    ),
    hours,
    weekdays,
    trend,
    trendUnit: window.trendUnit,
    topTracks: rows.topTracks.map((row) => ({
      trackId: row.trackId ?? "",
      name: row.name,
      artistNames: artistNames(row.artists),
      imageUrl: row.imageUrl,
      externalUrl: row.externalUrl,
      service: isServiceId(row.service) ? row.service : null,
      isrc: row.isrc ?? null,
      links: providerLinks(row.links),
      listens: row.listens,
    })),
    topArtists: rows.topArtists.map((row) => ({
      name: row.name,
      imageUrl: row.imageUrl,
      listens: row.listens,
      tracks: row.tracks,
      links: providerLinks(row.links),
      musicbrainzId: row.musicbrainzId,
    })),
    onePlayTracks: rows.onePlay?.count ?? 0,
    lateNightListens:
      (hours[22] ?? 0) +
      (hours[23] ?? 0) +
      (hours[0] ?? 0) +
      (hours[1] ?? 0) +
      (hours[2] ?? 0) +
      (hours[3] ?? 0) +
      (hours[4] ?? 0),
    busiestDay:
      busiestDay === null
        ? null
        : { date: busiestDay.bucket, listens: busiestDay.listens },
  };
}

/** What the previous equal-length period looked like, for the overview deltas. */
interface PreviousReport {
  readonly fromMs: number;
  readonly toMs: number;
  readonly totals: TotalsRow;
  readonly artists: number;
  readonly days: readonly BucketRow[];
  readonly trend: readonly TrendRow[];
}

/**
 * The equal-length period immediately before `window`, counted in local days.
 *
 * Subtracting the window's millisecond length gives a previous week that
 * crosses the same DST change, so a spring week is 167 hours and the pair is
 * not actually equal in local days. Walking back by day keys keeps both
 * periods the same number of calendar days, which is what the deltas compare.
 */
const previousWindow = (
  zone: string,
  window: StatsWindow,
): StatsWindow | null => {
  if (window.fromMs <= 0) return null;

  const firstDay = isoDayNumber(localDayKey(zone, window.fromMs));
  const lastDay = isoDayNumber(localDayKey(zone, window.toMs));
  const start =
    firstDay === null || lastDay === null
      ? null
      : startOfLocalDayKey(
          zone,
          isoDayFromNumber(firstDay - (lastDay - firstDay + 1)),
        );
  const toMs = window.fromMs - 1;

  if (start === null || toMs <= start) return null;

  return { fromMs: Math.max(0, start), toMs };
};

const readPrevious = (
  sql: Sql,
  zone: string,
  window: StatsWindow,
  trendUnit: "day" | "month",
): PreviousReport | null => {
  const previous = previousWindow(zone, window);

  if (previous === null) return null;

  const range = bounds(previous.fromMs, previous.toMs);
  const totals = readTotals(sql, range);

  if (totals === undefined) return null;

  const segments = rangeSegments(zone, range, totals);

  return {
    fromMs: previous.fromMs,
    toMs: previous.toMs,
    totals,
    artists: readArtistCount(sql, range)?.artists ?? 0,
    days: readDays(sql, segments, range),
    trend: readTrend(sql, segments, range, trendUnit),
  };
};

const computeInsights = (
  sql: Sql,
  zone: string,
  window: StatsWindow,
  now: number,
): ListeningInsights => {
  const range = bounds(window.fromMs, window.toMs);
  const totals = readTotals(sql, range);
  const segments = rangeSegments(zone, range, totals);
  const trendUnit = window.toMs - window.fromMs <= 31 * DAY_MS ? "day" : "month";

  const rows: ListeningRows = {
    totals,
    days: readDays(sql, segments, range),
    artistCount: readArtistCount(sql, range),
    topTracks: readTopTracks(sql, range),
    topArtists: readTopArtists(sql, range),
    hours: readHours(sql, segments, range),
    weekdays: readWeekdays(sql, segments, range),
    trend: readTrend(sql, segments, range, trendUnit),
    onePlay: readOnePlayCount(sql, range),
    newTracks: readNewTracks(sql, range),
  };

  const insights = buildInsights(rows, zone, { ...window, now, trendUnit });
  const previous = readPrevious(sql, zone, window, trendUnit);

  if (previous === null) return insights;

  return {
    ...insights,
    previous: {
      fromMs: previous.fromMs,
      toMs: previous.toMs,
      listens: previous.totals.listens,
      tracks: previous.totals.tracks,
      artists: previous.artists,
      listeningMs: previous.totals.listeningMs,
      activeDays: previous.days.length,
      streak: computeStreaks(
        previous.days.map((row) => row.bucket),
        localDayKey(zone, previous.toMs),
      ),
      // Index-aligned with the current trend so the daily chart can pair bars.
      trend: trendSeries(
        previous.trend,
        zone,
        { fromMs: previous.fromMs, toMs: previous.toMs },
        trendUnit,
      ).map((bucket) => bucket.listens),
    },
  };
};

/** One account's listening aggregates for a window, in the account's zone. */
export const insights = (
  sql: Sql,
  timezone: string,
  query: StatsQuery,
  now = Date.now(),
): ListeningInsights => {
  const zone = usableZone(timezone);
  const window = resolveWindow(zone, query, now);

  return computeInsights(sql, zone, window, now);
};

/* -------------------------------------------------------------------------- */
/* Weeks                                                                      */
/* -------------------------------------------------------------------------- */

export interface WeeklyHistoryQuery {
  /** The oldest week already shown; the page starts after it. */
  readonly cursor: string | null;
  readonly limit: number;
}

const readFirstLast = (sql: Sql) =>
  sql.exec<{ firstPlayedAtMs: number | null; lastPlayedAtMs: number | null }>(
    `select min(played_at_ms) as firstPlayedAtMs, max(played_at_ms) as lastPlayedAtMs
     from plays where duplicate_of is null`,
  )[0];

const readWeeklySummaries = (
  sql: Sql,
  segments: readonly ZoneSegment[],
  cursor: string | null,
  limit: number,
): readonly WeeklySummaryRow[] =>
  querySegments<WeeklySummaryRow>(
    sql,
    segments,
    `select
       weekStart,
       count(*) as listens,
       count(distinct trackId) as tracks,
       coalesce(sum(durationMs), 0) as listeningMs,
       count(distinct day) as activeDays
     from (
       select
         date(p.played_at_ms / 1000, 'unixepoch', ${localTime}, 'weekday 0', '-6 days') as weekStart,
         date(p.played_at_ms / 1000, 'unixepoch', ${localTime}) as day,
         p.track_id as trackId,
         t.duration_ms as durationMs
       from plays p
       ${segmentJoin}
       inner join tracks t on t.id = p.track_id
       where p.duplicate_of is null
     )
     ${cursor === null ? "" : "where weekStart < ?"}
     group by weekStart
     order by weekStart desc
     limit ?`,
    cursor === null ? [limit + 1] : [cursor, limit + 1],
  );

/** Observed Monday-start weeks, newest first, paged by week-start cursor. */
export const weeklyHistory = (
  sql: Sql,
  timezone: string,
  query: WeeklyHistoryQuery,
): WeeklyHistory => {
  const zone = usableZone(timezone);
  const limit = clamp(query.limit, 1, 52);
  const span = readFirstLast(sql);

  if (span === undefined || span.firstPlayedAtMs === null || span.lastPlayedAtMs === null) {
    return { weeks: [], hasMore: false };
  }

  const segments = zoneSegments(zone, span.firstPlayedAtMs, span.lastPlayedAtMs);
  const rows = readWeeklySummaries(sql, segments, query.cursor, limit);

  return {
    weeks: rows.slice(0, limit).map((row) => ({
      weekStart: row.weekStart,
      listens: row.listens,
      tracks: row.tracks,
      listeningMs: row.listeningMs,
      activeDays: row.activeDays,
    })),
    hasMore: rows.length > limit,
  };
};

interface WeekWindow {
  readonly weekStart: string;
  readonly weekEnd: string;
  readonly fromMs: number;
  readonly toMs: number;
}

/** Bounds for a Monday-start local week in an IANA zone. */
export const weekWindow = (
  zone: string,
  weekStart: string,
  now: number,
): WeekWindow | null => {
  const monday = startOfWeek(weekStart);
  const dayNumber = monday === null ? null : isoDayNumber(monday);

  if (monday === null || dayNumber === null || monday !== weekStart) return null;

  const fromMs = startOfLocalDayKey(zone, monday);
  const nextMonday = startOfLocalDayKey(zone, isoDayFromNumber(dayNumber + 7));

  if (fromMs === null || nextMonday === null) return null;

  return {
    weekStart: monday,
    weekEnd: isoDayFromNumber(dayNumber + 6),
    fromMs,
    toMs: Math.min(nextMonday - 1, now),
  };
};

/** One week's complete insights payload, or null for a day that is not a Monday. */
export const weeklyInsights = (
  sql: Sql,
  timezone: string,
  weekStart: string,
  now = Date.now(),
): WeeklyInsights | null => {
  const zone = usableZone(timezone);
  const bounds = weekWindow(zone, weekStart, now);

  // A week that has not started yet is a bad request, not an empty week.
  if (bounds === null || bounds.fromMs > now) return null;

  const week = computeInsights(sql, zone, bounds, now);

  return {
    weekStart: bounds.weekStart,
    weekEnd: bounds.weekEnd,
    isPartial: bounds.toMs < bounds.fromMs + 7 * DAY_MS - 1,
    insights: { ...week, generatedAt: now },
  };
};

/* -------------------------------------------------------------------------- */
/* Top lists                                                                  */
/* -------------------------------------------------------------------------- */

export type TopKind = "tracks" | "artists" | "albums";

export interface TopQuery extends StatsQuery {
  readonly kind: TopKind;
  readonly limit: number;
  readonly offset: number;
}

type TopTrackPageRow = {
  trackId: string | null;
  service: string | null;
  name: string;
  artists: string;
  album: string | null;
  imageUrl: string | null;
  url: string | null;
  listens: number;
};

type TopArtistPageRow = {
  name: string;
  imageUrl: string | null;
  listens: number;
  tracks: number;
};

type TopAlbumPageRow = {
  name: string;
  artists: string;
  imageUrl: string | null;
  listens: number;
  tracks: number;
};

const readTopTrackPage = (sql: Sql, range: Bounds, limit: number, offset: number) =>
  sql.exec<TopTrackPageRow>(
    `with link as (
       select
         track_id,
         service,
         external_id,
         url,
         row_number() over (
           partition by track_id
           order by ${servicePriority()}, service
         ) as position
       from track_sources
     )
     select
       l.external_id as trackId,
       l.service as service,
       t.title as name,
       t.artists as artists,
       t.album as album,
       t.image_url as imageUrl,
       l.url as url,
       count(*) as listens
     from plays p
     inner join tracks t on t.id = p.track_id
     left join link l on l.track_id = p.track_id and l.position = 1
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by p.track_id
     order by listens desc, t.title asc
     limit ? offset ?`,
    range.fromMs,
    range.toMs,
    limit,
    offset,
  );

const readTopArtistPage = (sql: Sql, range: Bounds, limit: number, offset: number) =>
  sql.exec<TopArtistPageRow>(
    `select
       a.name as name,
       -- A stored artist portrait wins; when the store never saw the artist's
       -- own page, the best track cover still gives the row an image.
       coalesce(
         (select max(s.image_url) from artist_sources s
          where lower(trim(s.name)) = lower(trim(a.name)) and s.image_url is not null),
         max(t.image_url)
       ) as imageUrl,
       count(*) as listens,
       count(distinct p.track_id) as tracks
     from plays p
     inner join track_artists a on a.track_id = p.track_id
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?
     group by a.name
     order by listens desc, name asc
     limit ? offset ?`,
    range.fromMs,
    range.toMs,
    limit,
    offset,
  );

const readTopAlbumPage = (sql: Sql, range: Bounds, limit: number, offset: number) =>
  sql.exec<TopAlbumPageRow>(
    `select
       t.album as name,
       min(t.artists) as artists,
       max(t.image_url) as imageUrl,
       count(*) as listens,
       count(distinct p.track_id) as tracks
     from plays p
     inner join tracks t on t.id = p.track_id
     where p.duplicate_of is null and t.album is not null
       and p.played_at_ms >= ? and p.played_at_ms <= ?
     -- An album is its title plus its primary album artist, so two different
     -- "Greatest Hits" stay apart instead of merging their plays.
     group by t.album, json_extract(t.artists, '$[0]')
     order by listens desc, name asc
     limit ? offset ?`,
    range.fromMs,
    range.toMs,
    limit,
    offset,
  );

/**
 * How many rows the whole list has. Only asked for on the first page: a
 * count over 70,000 plays on every scroll page would be wasted work.
 */
const readTopTotal = (sql: Sql, kind: TopKind, range: Bounds): number => {
  if (kind === "tracks") {
    return (
      sql.exec<CountRow>(
        `select count(distinct p.track_id) as count
         from plays p
         where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?`,
        range.fromMs,
        range.toMs,
      )[0]?.count ?? 0
    );
  }

  if (kind === "artists") {
    return (
      sql.exec<CountRow>(
        `select count(distinct a.name) as count
         from plays p
         inner join track_artists a on a.track_id = p.track_id
         where p.duplicate_of is null and p.played_at_ms >= ? and p.played_at_ms <= ?`,
        range.fromMs,
        range.toMs,
      )[0]?.count ?? 0
    );
  }

  return (
    sql.exec<CountRow>(
      `select count(*) as count from (
         select t.album, json_extract(t.artists, '$[0]') as albumArtist
         from plays p
         inner join tracks t on t.id = p.track_id
         where p.duplicate_of is null and t.album is not null
           and p.played_at_ms >= ? and p.played_at_ms <= ?
         group by t.album, json_extract(t.artists, '$[0]')
       )`,
      range.fromMs,
      range.toMs,
    )[0]?.count ?? 0
  );
};

/** Top tracks, artists or albums from history, paged for an infinite list. */
export const top = (
  sql: Sql,
  timezone: string,
  query: TopQuery,
  now = Date.now(),
): TopPage => {
  const zone = usableZone(timezone);
  const window = resolveWindow(zone, query, now);
  const range = bounds(window.fromMs, window.toMs);
  const limit = clamp(query.limit, 1, 100);
  const offset = Math.max(0, Math.trunc(query.offset));
  // Only the first page carries the total; later pages repeat it as null.
  const total = offset === 0 ? readTopTotal(sql, query.kind, range) : null;

  // One extra row tells the list whether another page exists.
  if (query.kind === "tracks") {
    const rows = readTopTrackPage(sql, range, limit + 1, offset);
    const page = rows.slice(0, limit);

    return {
      kind: "tracks",
      source: "history",
      total,
      rows: page.map((row) => ({
        type: "track" as const,
        service: isServiceId(row.service) ? row.service : null,
        trackId: row.trackId ?? "",
        name: row.name,
        artistNames: artistNames(row.artists),
        album: row.album,
        imageUrl: row.imageUrl,
        externalUrl: row.url,
        listens: row.listens,
      })),
      hasMore: rows.length > limit,
      nextOffset: rows.length > limit ? offset + page.length : null,
    };
  }

  if (query.kind === "artists") {
    const rows = readTopArtistPage(sql, range, limit + 1, offset);
    const page = rows.slice(0, limit);

    return {
      kind: "artists",
      source: "history",
      total,
      rows: page.map((row) => ({
        type: "artist" as const,
        service: null,
        name: row.name,
        imageUrl: row.imageUrl,
        externalUrl: null,
        listens: row.listens,
        tracks: row.tracks,
      })),
      hasMore: rows.length > limit,
      nextOffset: rows.length > limit ? offset + page.length : null,
    };
  }

  const rows = readTopAlbumPage(sql, range, limit + 1, offset);
  const page = rows.slice(0, limit);

  return {
    kind: "albums",
    source: "history",
    total,
    rows: page.map((row) => ({
      type: "album" as const,
      service: null,
      name: row.name,
      artistNames: artistNames(row.artists),
      imageUrl: row.imageUrl,
      externalUrl: null,
      listens: row.listens,
      tracks: row.tracks,
    })),
    hasMore: rows.length > limit,
    nextOffset: rows.length > limit ? offset + page.length : null,
  };
};

/* -------------------------------------------------------------------------- */
/* Public summary                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The public profile's numbers (ARCHITECTURE §11).
 *
 * Only high-level totals and top lists leave the store: never a timestamp, a
 * per-day breakdown or a recent play, so a public profile cannot reveal when
 * someone listens.
 */
export const publicSummary = (
  sql: Sql,
  timezone: string,
  period: PublicSummaryPeriod,
  now = Date.now(),
): PublicSummary => {
  const zone = usableZone(timezone);
  const window = resolveWindow(zone, { range: period, fromDay: null, toDay: null }, now);
  const range = bounds(window.fromMs, window.toMs);
  const totals = readTotals(sql, range) ?? zeroTotals();
  const segments = rangeSegments(zone, range, totals);
  const streak = computeStreaks(
    readDays(sql, segments, range).map((row) => row.bucket),
    localDayKey(zone, window.toMs),
  );

  return {
    period,
    listens: totals.listens,
    listeningMs: totals.listeningMs,
    artists: readArtistCount(sql, range)?.artists ?? 0,
    streak: { current: streak.current, longest: streak.longest },
    topArtists: readTopArtists(sql, range).map((row) => ({
      name: row.name,
      listens: row.listens,
      // The only image a public page may show comes from the store's own
      // column, never from a request or a provider response read here.
      imageUrl: row.imageUrl,
    })),
    // §11: title and artist only, so a public profile never shows how often
    // something was played. The ranking order still comes from the play count.
    topTracks: readTopTracks(sql, range).map((row) => ({
      name: row.name,
      artistNames: artistNames(row.artists),
      imageUrl: row.imageUrl,
    })),
  };
};
