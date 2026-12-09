import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isoDayFromNumber, isoDayNumber } from "~/lib/weeks";

import type { PlaySource, ServiceId } from "../services/model";
import {
  insights,
  localDayKey,
  publicSummary,
  resolveWindow,
  startOfLocalDay,
  startOfLocalDayKey,
  top,
  weeklyHistory,
  weeklyInsights,
  zoneSegments,
} from "./stats";
import type { Sql, SqlValue } from "./sql";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const start = Date.UTC(2026, 9, 1, 0, 0);
const end = Date.UTC(2026, 9, 31, 23, 59, 59);
const hour = 3_600_000;
/** A fixed "now" after the October range, so custom reads are deterministic. */
const later = Date.UTC(2026, 10, 5, 12, 0);

let sequence = 0;

const addTrack = (options: {
  readonly id: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly durationMs: number | null;
  readonly album?: string | null;
  readonly imageUrl?: string | null;
  readonly service?: ServiceId;
  readonly url?: string | null;
  readonly isrc?: string | null;
}): number => {
  sequence += 1;
  store.sql.exec(
    "insert into tracks (norm_key, title, artists, album, duration_ms, image_url, isrc) values (?, ?, ?, ?, ?, ?, ?)",
    `key-${sequence}`,
    options.title,
    JSON.stringify(options.artists),
    options.album ?? null,
    options.durationMs,
    options.imageUrl ?? null,
    options.isrc ?? null,
  );
  const trackId =
    store.sql.exec<{ id: number }>("select last_insert_rowid() as id")[0]?.id ?? 0;

  options.artists.forEach((name, position) => {
    store.sql.exec(
      "insert into track_artists (track_id, position, name) values (?, ?, ?)",
      trackId,
      position,
      name,
    );
  });
  store.sql.exec(
    "insert into track_sources (track_id, service, external_id, url) values (?, ?, ?, ?)",
    trackId,
    options.service ?? "spotify",
    options.id,
    options.url ?? null,
  );

  return trackId;
};

/** Another provider that has seen a track, as ingest stores it. */
const addTrackSource = (options: {
  readonly trackId: number;
  readonly service: string;
  readonly externalId: string;
  readonly url?: string | null;
}): void => {
  store.sql.exec(
    "insert into track_sources (track_id, service, external_id, url) values (?, ?, ?, ?)",
    options.trackId,
    options.service,
    options.externalId,
    options.url ?? null,
  );
};

const addPlay = (
  trackId: number,
  playedAtMs: number,
  source: PlaySource = "spotify",
): number => {
  store.sql.exec(
    "insert into plays (track_id, played_at_ms, source, source_play_id, precision) values (?, ?, ?, ?, 'exact')",
    trackId,
    playedAtMs,
    source,
    `${source}:${trackId}:${playedAtMs}`,
  );

  return store.sql.exec<{ id: number }>("select last_insert_rowid() as id")[0]?.id ?? 0;
};

const addArtistSource = (options: {
  readonly name: string;
  readonly service: string;
  readonly externalId: string;
  readonly url?: string | null;
  readonly imageUrl?: string | null;
  readonly musicbrainzId?: string | null;
}): void => {
  store.sql.exec(
    "insert into artist_sources (name, service, external_id, url, image_url, musicbrainz_id) values (?, ?, ?, ?, ?, ?)",
    options.name,
    options.service,
    options.externalId,
    options.url ?? null,
    options.imageUrl ?? null,
    options.musicbrainzId ?? null,
  );
};

const october = (zone = "UTC", now = later) =>
  insights(
    store.sql,
    zone,
    {
      range: "custom",
      fromDay: "2026-10-01",
      toDay: "2026-10-31",
    },
    now,
  );

const seedTwoTracks = () => {
  const one = addTrack({
    id: "t1",
    title: "One",
    artists: ["Artist A"],
    durationMs: 180_000,
  });
  const two = addTrack({
    id: "t2",
    title: "Two",
    artists: ["Artist B"],
    durationMs: 240_000,
  });

  return { one, two };
};

describe("insights", () => {
  it("aggregates listens, hours, weekdays and streaks in the user's timezone", () => {
    const { one, two } = seedTwoTracks();

    addPlay(one, start + 10 * hour);
    addPlay(one, start + 23 * hour);
    addPlay(two, start + 25 * hour); // 02 Oct 01:00
    addPlay(two, start + 47 * hour + 30 * 60_000); // 02 Oct 23:30
    addPlay(one, start + 84 * hour); // 04 Oct 12:00

    const data = october();

    expect(data.totals).toMatchObject({
      listens: 5,
      tracks: 2,
      artists: 2,
      listeningMs: 3 * 180_000 + 2 * 240_000,
      activeDays: 3,
    });
    expect(data.hours[10]).toBe(1);
    expect(data.hours[23]).toBe(2);
    expect(data.hours[1]).toBe(1);
    expect(data.hours[12]).toBe(1);
    expect(data.weekdays).toEqual([0, 0, 0, 2, 2, 0, 1]);
    expect(data.lateNightListens).toBe(3);
    expect(data.topTracks.map((track) => [track.trackId, track.listens])).toEqual([
      ["t1", 3],
      ["t2", 2],
    ]);
    expect(data.topTracks[0]?.artistNames).toBe("Artist A");
    expect(data.topTracks.map((track) => track.service)).toEqual([
      "spotify",
      "spotify",
    ]);
    expect(data.topArtists.map((artist) => [artist.name, artist.listens])).toEqual([
      ["Artist A", 3],
      ["Artist B", 2],
    ]);
    expect(data.topArtists[0]?.imageUrl).toBeNull();
    expect(data.onePlayTracks).toBe(0);
    expect(data.streak).toEqual({
      current: 0,
      longest: 2,
      longestEndedOn: "2026-10-02",
    });
    expect(data.busiestDay).toEqual({ date: "2026-10-01", listens: 2 });
    expect(data.trendUnit).toBe("day");
    expect(data.trend).toHaveLength(31);
    expect(
      data.trend.find((bucket) => bucket.bucket === "2026-10-01"),
    ).toMatchObject({ listens: 2, listeningMs: 2 * 180_000 });
  });

  it("uses the best track cover for each artist and reports a track's service", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/aaa.jpg",
      service: "apple-music",
      url: "https://music.apple.com/song/1",
    });
    const two = addTrack({
      id: "t2",
      title: "Two",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/zzz.jpg",
    });
    const three = addTrack({
      id: "t3",
      title: "Three",
      artists: ["Artist B"],
      durationMs: 180_000,
    });

    addPlay(one, start + hour);
    addPlay(two, start + 2 * hour);
    addPlay(three, start + 3 * hour);

    const data = october();

    // max() ignores a null cover and picks the lexicographically greatest URL.
    expect(data.topArtists.map((artist) => [artist.name, artist.imageUrl])).toEqual([
      ["Artist A", "https://i.scdn.co/image/zzz.jpg"],
      ["Artist B", null],
    ]);
    expect(data.topTracks.map((track) => track.service)).toEqual([
      "apple-music",
      "spotify",
      "spotify",
    ]);
  });

  it("links top artists directly from stored refs, tolerating name case and spacing", () => {
    const { one } = seedTwoTracks();

    addPlay(one, start + 10 * hour);
    addArtistSource({
      name: "artist a",
      service: "spotify",
      externalId: "sp-artist",
      url: "https://open.spotify.com/artist/sp-artist",
      imageUrl: "https://i.scdn.co/image/a.jpg",
      musicbrainzId: "mbid-1",
    });
    addArtistSource({
      name: "  Artist A ",
      service: "soundcloud",
      externalId: "sc-artist",
      url: "https://soundcloud.com/artist-a",
    });
    // An unknown service and an unsafe URL are never offered as links.
    addArtistSource({
      name: "Artist A",
      service: "mystery",
      externalId: "x",
      url: "https://example.com/x",
    });
    addArtistSource({
      name: "Artist A",
      service: "apple-music",
      externalId: "am-artist",
      url: "javascript:alert(1)",
    });

    const artist = october().topArtists[0];

    expect(artist).toMatchObject({
      name: "Artist A",
      listens: 1,
      tracks: 1,
      musicbrainzId: "mbid-1",
    });
    expect(artist?.links).toHaveLength(2);
    expect(artist?.links).toEqual(
      expect.arrayContaining([
        {
          service: "spotify",
          url: "https://open.spotify.com/artist/sp-artist",
        },
        { service: "soundcloud", url: "https://soundcloud.com/artist-a" },
      ]),
    );
  });

  it("exposes a track's ISRC and each provider's stored page", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      isrc: "GB55B1100082",
      service: "spotify",
      url: "https://open.spotify.com/track/sp1",
    });

    addTrackSource({
      trackId: one,
      service: "apple-music",
      externalId: "am1",
      url: "https://music.apple.com/song/am1",
    });
    addTrackSource({
      trackId: one,
      service: "youtube-music",
      externalId: "yt1",
      url: "https://music.youtube.com/watch?v=yt1",
    });
    // Unknown services, unsafe URLs and rows without a URL are never offered;
    // the safest interpretation is to fall back to a search for that provider.
    addTrackSource({
      trackId: one,
      service: "mystery",
      externalId: "x1",
      url: "https://example.com/x1",
    });
    addTrackSource({
      trackId: one,
      service: "soundcloud",
      externalId: "sc1",
      url: "javascript:alert(1)",
    });
    addTrackSource({
      trackId: one,
      service: "lastfm",
      externalId: "lf1",
      url: null,
    });

    addPlay(one, start + hour);

    const track = october().topTracks[0];

    // The existing fields stay as they were, so an older client still works.
    expect(track).toMatchObject({
      trackId: "t1",
      service: "spotify",
      externalUrl: "https://open.spotify.com/track/sp1",
      isrc: "GB55B1100082",
    });
    expect(track?.links).toHaveLength(3);
    expect(track?.links).toEqual(
      expect.arrayContaining([
        { service: "spotify", url: "https://open.spotify.com/track/sp1" },
        { service: "apple-music", url: "https://music.apple.com/song/am1" },
        {
          service: "youtube-music",
          url: "https://music.youtube.com/watch?v=yt1",
        },
      ]),
    );
  });

  it("reports no ISRC and no links when the store never saw them", () => {
    const { one } = seedTwoTracks();

    addPlay(one, start + hour);

    const track = october().topTracks[0];

    expect(track?.isrc).toBeNull();
    // The only stored source has no page, so the row falls back to a search.
    expect(track?.links).toEqual([]);
  });

  it("counts only tracks first played inside the range as new", () => {
    const { one, two } = seedTwoTracks();

    // Two's first play is before October, so its October listen is not new.
    addPlay(two, Date.UTC(2026, 8, 20, 12));
    addPlay(one, start + 2 * hour);
    addPlay(two, start + 3 * hour);

    const data = october();

    expect(data.totals.tracks).toBe(2);
    expect(data.totals.newTracks).toBe(1);
  });

  it("produces the same numbers in a non-UTC zone", () => {
    const { one, two } = seedTwoTracks();

    // The same local times as the UTC case, one hour earlier in UTC because
    // London is on BST in October.
    addPlay(one, start + 9 * hour);
    addPlay(one, start + 22 * hour);
    addPlay(two, start + 24 * hour); // 02 Oct 01:00 local
    addPlay(two, start + 46 * hour + 30 * 60_000); // 02 Oct 23:30 local
    addPlay(one, start + 83 * hour); // 04 Oct 12:00 local

    const data = october("Europe/London");

    expect(data.totals).toMatchObject({
      listens: 5,
      tracks: 2,
      artists: 2,
      activeDays: 3,
    });
    expect(data.hours[10]).toBe(1);
    expect(data.hours[23]).toBe(2);
    expect(data.hours[1]).toBe(1);
    expect(data.hours[12]).toBe(1);
    expect(data.weekdays).toEqual([0, 0, 0, 2, 2, 0, 1]);
    expect(data.busiestDay).toEqual({ date: "2026-10-01", listens: 2 });
    expect(data.streak.longestEndedOn).toBe("2026-10-02");
  });

  it("scopes the aggregate to the range and ignores duplicate reports", () => {
    const { one } = seedTwoTracks();

    addPlay(one, start + 10 * hour);
    addPlay(one, end + 24 * hour);
    addPlay(one, start + 12 * hour, "lastfm");
    store.sql.exec(
      "update plays set duplicate_of = (select min(id) from plays) where source = 'lastfm'",
    );

    const data = october();

    expect(data.totals.listens).toBe(1);
    expect(data.totals.firstPlayedAtMs).toBe(start + 10 * hour);
    expect(data.topTracks.map((track) => [track.trackId, track.listens])).toEqual([
      ["t1", 1],
    ]);
    expect(data.onePlayTracks).toBe(1);
  });

  it("reports the previous equal period for the overview deltas", () => {
    const { one } = seedTwoTracks();
    const now = Date.UTC(2026, 9, 20, 12);

    addPlay(one, now - 2 * 24 * hour);
    addPlay(one, now - 10 * 24 * hour);
    addPlay(one, now - 12 * 24 * hour);

    const data = insights(
      store.sql,
      "UTC",
      { range: "7d", fromDay: null, toDay: null },
      now,
    );

    expect(data.totals.listens).toBe(1);
    expect(data.previous?.listens).toBe(2);
    expect(data.previous?.activeDays).toBe(2);
    // One bar per day, index-aligned with the current trend, so an empty day
    // is a zero rather than a missing bar.
    expect(data.previous?.trend).toHaveLength(data.trend.length);
    expect(data.previous?.trend?.reduce((sum, value) => sum + value, 0)).toBe(2);
  });


  it("counts preset days from local day keys across a DST change", () => {
    const { one } = seedTwoTracks();
    // Europe/London moved to BST on 29 March 2026. A seven-day window ending
    // on the 31st must start at midnight on the 25th, not at 23:00 on the
    // 24th (which subtracting six 24-hour days lands on).
    const now = Date.UTC(2026, 2, 31, 12);

    expect(
      resolveWindow(
        "Europe/London",
        { range: "7d", fromDay: null, toDay: null },
        now,
      ),
    ).toEqual({ fromMs: Date.UTC(2026, 2, 25), toMs: now });

    // 23:30 local on the 24th belongs to the previous period, never to this
    // one; the old arithmetic pulled it into the "seven" days as an eighth.
    addPlay(one, Date.UTC(2026, 2, 24, 23, 30));
    addPlay(one, Date.UTC(2026, 2, 26, 12));

    const data = insights(
      store.sql,
      "Europe/London",
      { range: "7d", fromDay: null, toDay: null },
      now,
    );

    expect(data.totals.listens).toBe(1);
    expect(data.previous?.listens).toBe(1);
  });
  it("keeps six months and a year at 183 and 365 local days", () => {
    const zone = "Europe/London";
    const now = Date.UTC(2026, 9, 31, 12);
    const today = isoDayNumber(localDayKey(zone, now)) ?? 0;
    const localMidnight = (day: number): number =>
      startOfLocalDayKey(zone, isoDayFromNumber(day)) ?? 0;

    // `today` is the last day of the range, so 183 days start 182 days back
    // and 365 days start 364 back: the same spans storyRangeDays reports.
    expect(
      resolveWindow(zone, { range: "6m", fromDay: null, toDay: null }, now),
    ).toEqual({ fromMs: localMidnight(today - 182), toMs: now });
    expect(
      resolveWindow(zone, { range: "1y", fromDay: null, toDay: null }, now),
    ).toEqual({ fromMs: localMidnight(today - 364), toMs: now });
  });
  it("omits the previous period for all time", () => {
    const { one } = seedTwoTracks();
    addPlay(one, start + 10 * hour);

    const data = insights(
      store.sql,
      "UTC",
      { range: "all", fromDay: null, toDay: null },
      later,
    );

    expect(data.previous).toBeUndefined();
  });

  it("buckets local hours and days across both sides of a DST change", () => {
    const { one } = seedTwoTracks();

    // Europe/London leaves BST at 01:00 UTC on 25 Oct 2026. Both plays are at
    // 01:30 local, in the same local day, but an hour apart in UTC.
    addPlay(one, Date.UTC(2026, 9, 25, 0, 30));
    addPlay(one, Date.UTC(2026, 9, 25, 1, 30));

    const data = insights(
      store.sql,
      "Europe/London",
      { range: "custom", fromDay: "2026-10-25", toDay: "2026-10-25" },
      later,
    );

    expect(data.hours[1]).toBe(2);
    expect(data.weekdays).toEqual([0, 0, 0, 0, 0, 0, 2]);
    expect(data.totals.activeDays).toBe(1);
    expect(data.trend).toEqual([
      expect.objectContaining({ bucket: "2026-10-25", listens: 2 }),
    ]);
  });

  it("straddles the New York DST change without splitting the local hour", () => {
    const { one } = seedTwoTracks();

    // America/New_York returns to EST at 06:00 UTC on 1 Nov 2026; both plays
    // are 01:30 local.
    addPlay(one, Date.UTC(2026, 10, 1, 5, 30));
    addPlay(one, Date.UTC(2026, 10, 1, 6, 30));

    const data = insights(
      store.sql,
      "America/New_York",
      { range: "custom", fromDay: "2026-11-01", toDay: "2026-11-01" },
      later,
    );

    expect(data.hours[1]).toBe(2);
    expect(data.trend).toEqual([
      expect.objectContaining({ bucket: "2026-11-01", listens: 2 }),
    ]);
  });

  it("handles half-hour zones on the local day boundary", () => {
    const { one } = seedTwoTracks();

    // 18:30 UTC is midnight in India, so the play belongs to the next day.
    addPlay(one, Date.UTC(2026, 9, 1, 18, 30));

    const data = insights(
      store.sql,
      "Asia/Kolkata",
      { range: "custom", fromDay: "2026-10-01", toDay: "2026-10-02" },
      later,
    );

    expect(data.hours[0]).toBe(1);
    expect(data.totals.activeDays).toBe(1);
    expect(data.trend.map((bucket) => bucket.bucket)).toEqual([
      "2026-10-01",
      "2026-10-02",
    ]);
    expect(data.trend[1]).toMatchObject({ listens: 1 });
  });

  it("falls back to UTC for an unknown zone", () => {
    const { one } = seedTwoTracks();
    addPlay(one, start + 10 * hour);

    const data = insights(
      store.sql,
      "Not/AZone",
      { range: "custom", fromDay: "2026-10-01", toDay: "2026-10-01" },
      later,
    );

    expect(data.hours[10]).toBe(1);
  });
});

describe("timezone helpers", () => {
  it("starts a local day at the right instant on either side of DST", () => {
    // Midnight BST is 23:00 UTC the day before; midnight GMT is 00:00 UTC.
    expect(
      startOfLocalDay("Europe/London", Date.UTC(2026, 9, 24, 12)),
    ).toBe(Date.UTC(2026, 9, 23, 23));
    // The day the clocks go back starts at midnight BST, 23:00 UTC before.
    expect(
      startOfLocalDay("Europe/London", Date.UTC(2026, 9, 25, 12)),
    ).toBe(Date.UTC(2026, 9, 24, 23));
  });

  it("reports the local day for a UTC timestamp", () => {
    expect(localDayKey("America/New_York", Date.UTC(2026, 9, 2, 2, 0))).toBe(
      "2026-10-01",
    );
  });

  it("splits a range into one segment per constant offset", () => {
    const segments = zoneSegments(
      "Europe/London",
      Date.UTC(2026, 9, 24),
      Date.UTC(2026, 9, 26),
    );

    expect(segments.map((segment) => segment.offsetMinutes)).toEqual([60, 0]);
    expect(segments[1]?.startMs).toBe(Date.UTC(2026, 9, 25, 1));
  });
});

describe("weekly listening reads", () => {
  it("groups observed listens into Monday weeks and pages older history", () => {
    const { one, two } = seedTwoTracks();

    addPlay(one, Date.UTC(2026, 8, 27, 23, 30));
    addPlay(one, Date.UTC(2026, 9, 4, 23, 30));
    addPlay(two, Date.UTC(2026, 9, 5, 0, 30));

    const history = weeklyHistory(store.sql, "UTC", {
      cursor: null,
      limit: 12,
    });

    expect(history).toEqual({
      weeks: [
        {
          weekStart: "2026-10-05",
          listens: 1,
          tracks: 1,
          listeningMs: 240_000,
          activeDays: 1,
        },
        {
          weekStart: "2026-09-28",
          listens: 1,
          tracks: 1,
          listeningMs: 180_000,
          activeDays: 1,
        },
        {
          weekStart: "2026-09-21",
          listens: 1,
          tracks: 1,
          listeningMs: 180_000,
          activeDays: 1,
        },
      ],
      hasMore: false,
    });

    const older = weeklyHistory(store.sql, "UTC", {
      cursor: "2026-09-28",
      limit: 2,
    });
    expect(older.weeks.map((week) => week.weekStart)).toEqual(["2026-09-21"]);
    expect(older.hasMore).toBe(false);

    const firstPage = weeklyHistory(store.sql, "UTC", {
      cursor: null,
      limit: 2,
    });
    expect(firstPage.weeks.map((week) => week.weekStart)).toEqual([
      "2026-10-05",
      "2026-09-28",
    ]);
    expect(firstPage.hasMore).toBe(true);
  });

  it("uses the local offset at week boundaries", () => {
    const { one } = seedTwoTracks();
    addPlay(one, Date.UTC(2026, 9, 5, 4, 30));

    const history = weeklyHistory(store.sql, "America/Chicago", {
      cursor: null,
      limit: 12,
    });

    expect(history.weeks[0]?.weekStart).toBe("2026-09-28");
  });

  it("keeps a Sunday-only week when reading west of UTC", () => {
    const { one } = seedTwoTracks();
    addPlay(one, Date.UTC(2026, 9, 12, 4, 30));

    const history = weeklyHistory(store.sql, "America/Chicago", {
      cursor: null,
      limit: 12,
    });

    expect(history.weeks).toEqual([
      {
        weekStart: "2026-10-05",
        listens: 1,
        tracks: 1,
        listeningMs: 180_000,
        activeDays: 1,
      },
    ]);
  });

  it("returns the complete insights payload for a historical week", () => {
    const { one } = seedTwoTracks();
    addPlay(one, Date.UTC(2026, 9, 5, 10));
    addPlay(one, Date.UTC(2026, 9, 12, 10));
    const now = Date.UTC(2026, 9, 20);

    const week = weeklyInsights(store.sql, "UTC", "2026-10-05", now);

    expect(week).not.toBeNull();
    expect(week?.weekStart).toBe("2026-10-05");
    expect(week?.weekEnd).toBe("2026-10-11");
    expect(week?.isPartial).toBe(false);
    expect(week?.insights.totals.listens).toBe(1);
    expect(week?.insights.totals.firstPlayedAtMs).toBe(Date.UTC(2026, 9, 5, 10));
    expect(week?.insights.trend).toHaveLength(7);
  });

  it("marks the current week partial and clamps it to now", () => {
    const { one } = seedTwoTracks();
    addPlay(one, Date.UTC(2026, 9, 5, 10));
    const now = Date.UTC(2026, 9, 7, 12);

    const week = weeklyInsights(store.sql, "UTC", "2026-10-05", now);

    expect(week?.isPartial).toBe(true);
    expect(week?.insights.trend.at(-1)?.bucket).toBe("2026-10-07");
  });

  it("rejects a day that is not a Monday", () => {
    expect(weeklyInsights(store.sql, "UTC", "2026-10-07", later)).toBeNull();
  });

  it("rejects a week that has not started yet", () => {
    const now = Date.UTC(2026, 9, 7, 12);

    expect(weeklyInsights(store.sql, "UTC", "2026-10-12", now)).toBeNull();
  });
});

const seedTop = () => {
  const one = addTrack({
    id: "t1",
    title: "One",
    artists: ["Artist A", "Guest"],
    album: "Album 1",
    durationMs: 180_000,
    url: "https://open.spotify.com/track/t1",
  });
  const two = addTrack({
    id: "t2",
    title: "Two",
    artists: ["Artist B"],
    album: "Album 2",
    durationMs: 240_000,
  });

  addPlay(one, start + hour);
  addPlay(one, start + 2 * hour);
  addPlay(one, start + 3 * hour);
  addPlay(two, start + 4 * hour);
  addPlay(two, start + 5 * hour);
};

const allTime = { range: "all" as const, fromDay: null, toDay: null };

describe("top", () => {
  it("ranks tracks with a service link and pages with an offset", () => {
    seedTop();

    const first = top(store.sql, "UTC", {
      ...allTime,
      kind: "tracks",
      limit: 1,
      offset: 0,
    });

    expect(first.kind).toBe("tracks");
    expect(first.hasMore).toBe(true);
    expect(first.nextOffset).toBe(1);
    expect(first.rows).toEqual([
      {
        type: "track",
        service: "spotify",
        trackId: "t1",
        name: "One",
        artistNames: "Artist A, Guest",
        album: "Album 1",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/track/t1",
        listens: 3,
      },
    ]);

    const second = top(store.sql, "UTC", {
      ...allTime,
      kind: "tracks",
      limit: 1,
      offset: 1,
    });

    expect(second.rows.map((row) => row.name)).toEqual(["Two"]);
    expect(second.hasMore).toBe(false);
    expect(second.nextOffset).toBeNull();
  });

  it("counts featured artists and ranks albums", () => {
    seedTop();

    const artists = top(store.sql, "UTC", {
      ...allTime,
      kind: "artists",
      limit: 10,
      offset: 0,
    });

    expect(artists.rows).toEqual([
      {
        type: "artist",
        service: null,
        name: "Artist A",
        imageUrl: null,
        externalUrl: null,
        listens: 3,
        tracks: 1,
      },
      {
        type: "artist",
        service: null,
        name: "Guest",
        imageUrl: null,
        externalUrl: null,
        listens: 3,
        tracks: 1,
      },
      {
        type: "artist",
        service: null,
        name: "Artist B",
        imageUrl: null,
        externalUrl: null,
        listens: 2,
        tracks: 1,
      },
    ]);

    const albums = top(store.sql, "UTC", {
      ...allTime,
      kind: "albums",
      limit: 10,
      offset: 0,
    });

    expect(albums.rows).toEqual([
      {
        type: "album",
        service: null,
        name: "Album 1",
        artistNames: "Artist A, Guest",
        imageUrl: null,
        externalUrl: null,
        listens: 3,
        tracks: 1,
      },
      {
        type: "album",
        service: null,
        name: "Album 2",
        artistNames: "Artist B",
        imageUrl: null,
        externalUrl: null,
        listens: 2,
        tracks: 1,
      },
    ]);
  });

  it("puts a stored artist portrait on the artists page before any artwork", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/track-cover.jpg",
    });

    addPlay(one, start + hour);
    addArtistSource({
      name: "  artist a ",
      service: "spotify",
      externalId: "sp-artist",
      imageUrl: "https://i.scdn.co/image/portrait.jpg",
    });

    const artists = top(store.sql, "UTC", {
      ...allTime,
      kind: "artists",
      limit: 10,
      offset: 0,
    });

    expect(artists.rows[0]).toMatchObject({
      name: "Artist A",
      imageUrl: "https://i.scdn.co/image/portrait.jpg",
    });
  });

  it("falls back to the best track cover when no portrait is stored", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/track-cover.jpg",
    });

    addPlay(one, start + hour);

    const artists = top(store.sql, "UTC", {
      ...allTime,
      kind: "artists",
      limit: 10,
      offset: 0,
    });

    expect(artists.rows[0]).toMatchObject({
      name: "Artist A",
      imageUrl: "https://i.scdn.co/image/track-cover.jpg",
    });
  });

  it("keeps albums with the same title but a different artist apart", () => {
    const one = addTrack({
      id: "gh1",
      title: "First Hit",
      artists: ["Artist A"],
      album: "Greatest Hits",
      durationMs: 180_000,
    });
    const two = addTrack({
      id: "gh2",
      title: "Second Hit",
      artists: ["Artist B"],
      album: "Greatest Hits",
      durationMs: 200_000,
    });

    addPlay(one, start + hour);
    addPlay(two, start + 2 * hour);
    addPlay(two, start + 3 * hour);

    const albums = top(store.sql, "UTC", {
      ...allTime,
      kind: "albums",
      limit: 10,
      offset: 0,
    });

    expect(albums.rows).toEqual([
      {
        type: "album",
        service: null,
        name: "Greatest Hits",
        artistNames: "Artist B",
        imageUrl: null,
        externalUrl: null,
        listens: 2,
        tracks: 1,
      },
      {
        type: "album",
        service: null,
        name: "Greatest Hits",
        artistNames: "Artist A",
        imageUrl: null,
        externalUrl: null,
        listens: 1,
        tracks: 1,
      },
    ]);
    expect(albums.total).toBe(2);
  });

  it("leaves duplicate reports out of the ranking", () => {
    seedTop();
    addPlay(
      store.sql.exec<{ id: number }>("select min(id) as id from plays")[0]?.id ?? 0,
      start + 30 * hour,
      "lastfm",
    );
    store.sql.exec(
      "update plays set duplicate_of = (select min(id) from plays) where source = 'lastfm'",
    );

    const tracks = top(store.sql, "UTC", {
      ...allTime,
      kind: "tracks",
      limit: 10,
      offset: 0,
    });

    expect(tracks.rows[0]).toMatchObject({ listens: 3 });
  });
});

describe("publicSummary", () => {
  it("returns high-level totals and top lists only", () => {
    const { one, two } = seedTwoTracks();
    addPlay(one, start + 10 * hour);
    addPlay(one, start + 11 * hour);
    addPlay(two, start + 12 * hour);

    const summary = publicSummary(store.sql, "UTC", "all", later);

    expect(summary).toEqual({
      period: "all",
      listens: 3,
      listeningMs: 2 * 180_000 + 240_000,
      artists: 2,
      // "Now" is weeks after the last play, so the run is not current.
      streak: { current: 0, longest: 1 },
      topArtists: [
        { name: "Artist A", listens: 2, imageUrl: null },
        { name: "Artist B", listens: 1, imageUrl: null },
      ],
      topTracks: [
        { name: "One", artistNames: "Artist A", imageUrl: null },
        { name: "Two", artistNames: "Artist B", imageUrl: null },
      ],
    });
    // No timestamps, per-day data, recent plays or per-track counts may leave
    // the store (§11: top tracks are title and artist only).
    expect(summary).not.toHaveProperty("trend");
    expect(summary).not.toHaveProperty("recent");
    expect(summary.topTracks[0]).not.toHaveProperty("listens");
  });

  it("carries only the store's own cover images", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/track.jpg",
    });

    addPlay(one, start + 10 * hour);

    const summary = publicSummary(store.sql, "UTC", "all", later);

    expect(summary.topArtists[0]).toEqual({
      name: "Artist A",
      listens: 1,
      imageUrl: "https://i.scdn.co/image/track.jpg",
    });
    expect(summary.topTracks[0]).toEqual({
      name: "One",
      artistNames: "Artist A",
      imageUrl: "https://i.scdn.co/image/track.jpg",
    });
  });

  it("prefers a stored portrait over the track's cover", () => {
    const one = addTrack({
      id: "t1",
      title: "One",
      artists: ["Artist A"],
      durationMs: 180_000,
      imageUrl: "https://i.scdn.co/image/track.jpg",
    });

    addPlay(one, start + 10 * hour);
    addArtistSource({
      name: "artist a",
      service: "spotify",
      externalId: "sp-artist",
      imageUrl: "https://i.scdn.co/image/portrait.jpg",
    });

    const summary = publicSummary(store.sql, "UTC", "all", later);

    expect(summary.topArtists[0]).toEqual({
      name: "Artist A",
      listens: 1,
      imageUrl: "https://i.scdn.co/image/portrait.jpg",
    });
    // Top tracks still carry the track's own cover, not the artist portrait.
    expect(summary.topTracks[0]?.imageUrl).toBe(
      "https://i.scdn.co/image/track.jpg",
    );
  });
});

/** Fails any statement that would exceed a Durable Object's parameter cap. */
const guardParameters = (sql: Sql) => {
  let maximum = 0;
  const guarded: Sql = {
    exec: <Row extends Record<string, SqlValue>>(
      query: string,
      ...params: readonly SqlValue[]
    ) => {
      if (params.length > 100) {
        throw new Error(`Statement bound ${params.length} parameters`);
      }

      maximum = Math.max(maximum, params.length);

      return sql.exec<Row>(query, ...params);
    },
    transaction: <A>(run: () => A) => sql.transaction(run),
  };

  return { sql: guarded, maximum: () => maximum };
};

describe("bound parameters", () => {
  it("stays inside the cap with more segments than an all-time read allows", () => {
    const { one } = seedTwoTracks();

    // Two plays a year from 2004 to 2026. America/New_York moves its clocks
    // twice a year, so the grouping needs well over 34 constant-offset
    // segments; binding three values each would blow the 100-parameter cap.
    for (let year = 2004; year <= 2026; year += 1) {
      addPlay(one, Date.UTC(year, 0, 15, 12));
      addPlay(one, Date.UTC(year, 6, 15, 12));
    }

    expect(
      zoneSegments(
        "America/New_York",
        Date.UTC(2004, 0, 15),
        Date.UTC(2026, 6, 15),
      ).length,
    ).toBeGreaterThan(34);

    const guarded = guardParameters(store.sql);

    const all = insights(
      guarded.sql,
      "America/New_York",
      { range: "all", fromDay: null, toDay: null },
      later,
    );
    expect(all.totals.listens).toBe(46);

    const weeks = weeklyHistory(guarded.sql, "America/New_York", {
      cursor: null,
      limit: 52,
    });
    expect(weeks.weeks).toHaveLength(46);

    expect(guarded.maximum()).toBeLessThanOrEqual(100);
  });
});
