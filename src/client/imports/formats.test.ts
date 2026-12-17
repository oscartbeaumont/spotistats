import { readFileSync } from "node:fs";

import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { importSources } from "~/api/imports";
import { ingestPlays } from "~/server/userStore/ingest";
import { openStore } from "~/server/userStore/testSql";

import type { FormatSample } from "./format";
import { detectFormat } from "./formats";
import { parse as parseApple } from "./formats/appleActivity";
import { parse as parseArchive } from "./formats/archive";
import { parse as parseCsv } from "./formats/genericCsv";
import { parse as parseSpotify } from "./formats/spotifyExtended";
import { parse as parseYouTube } from "./formats/youtubeTakeout";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const file = (name: string, text: string | Uint8Array): File =>
  new File([text as BlobPart], name);

const sampleOf = (name: string, text: string): FormatSample => ({
  name,
  text,
  bytes: new TextEncoder().encode(text),
});

const collect = async <A>(items: AsyncIterable<A>): Promise<A[]> => {
  const values: A[] = [];

  for await (const item of items) values.push(item);

  return values;
};

const skips = () => {
  const reasons: string[] = [];

  return {
    reasons,
    onSkip: (reason: string) => reasons.push(reason),
  };
};

describe("detection", () => {
  it("recognises each fixture and its generic CSV headers", () => {
    const cases = [
      ["spotify-extended.json", "spotify-extended"],
      ["apple-activity.csv", "apple-activity"],
      ["apple-unknown.csv", "apple-activity"],
      ["youtube-takeout.json", "youtube-takeout"],
      ["archive.json", "archive"],
      ["generic.csv", "csv"],
    ] as const;

    for (const [name, kind] of cases) {
      const format = detectFormat(sampleOf(name, fixture(name)));

      expect(format?.kind, name).toBe(kind);
    }
  });

  it("does not call an unknown JSON file a CSV", () => {
    const format = detectFormat(
      sampleOf("mystery.json", '{"something": "else"}'),
    );

    expect(format).toBeNull();
  });
});

describe("Spotify extended history", () => {
  it("keeps real listens and counts the podcast, short and broken rows", async () => {
    const skipped = skips();
    const plays = await collect(
      parseSpotify(file("spotify-extended.json", fixture("spotify-extended.json")), {
        onSkip: skipped.onSkip,
      }),
    );

    expect(plays).toHaveLength(2);
    expect(plays[0]).toMatchObject({
      playedAtMs: Date.parse("2023-05-01T12:00:00Z"),
      msPlayed: 210_000,
      precision: "exact",
      track: {
        service: "spotify",
        id: "4uLU6hMCjMI75M1A2tKUQC",
        title: "Midnight City",
        artists: ["M83"],
        album: "Hurry Up, We're Dreaming",
      },
    });
    // A local-file row has no Spotify id, so the parser derives a stable one.
    expect(plays[1]?.track.id).toMatch(/^spotify-file:/);
    expect(skipped.reasons).toEqual([
      "shorter than 30 seconds",
      "podcast or missing track metadata",
      "invalid timestamp",
    ]);
  });

  it("reads a zip of yearly files through the streaming entry reader", async () => {
    const zip = new JSZip();
    zip.file("Spotify Extended Streaming History/Streaming_History_Audio_2023.json", fixture("spotify-extended.json"));

    const bytes = await zip.generateAsync({ type: "uint8array" });
    const plays = await collect(parseSpotify(file("spotify-data.zip", bytes)));

    expect(plays.map((play) => play.track.title)).toEqual([
      "Midnight City",
      "Non-Stop",
    ]);
  });

  it("produces the same play ids for the same upload and writes them once", async () => {
    const fixtureFile = file("spotify-extended.json", fixture("spotify-extended.json"));
    const first = await collect(parseSpotify(fixtureFile));
    const second = await collect(parseSpotify(fixtureFile));

    expect(second.map((play) => play.sourcePlayId)).toEqual(
      first.map((play) => play.sourcePlayId),
    );

    const store = openStore();

    try {
      const batch = {
        source: importSources["spotify-extended"],
        plays: first,
      };
      const inserted = ingestPlays(store.sql, batch);
      const again = ingestPlays(store.sql, {
        ...batch,
        plays: second,
      });

      expect(inserted).toMatchObject({ inserted: 2, skipped: 0 });
      expect(again).toMatchObject({ inserted: 0, skipped: 2 });
    } finally {
      store.close();
    }
  });
});

describe("Apple play activity", () => {
  it("reads only PLAY_END rows and keeps a quoted comma in the title", async () => {
    const skipped = skips();
    const plays = await collect(
      parseApple(file("Apple Music Play Activity.csv", fixture("apple-activity.csv")), {
        onSkip: skipped.onSkip,
      }),
    );

    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({
      playedAtMs: Date.parse("2023-05-01T12:00:00Z"),
      msPlayed: 180_000,
      track: {
        service: "apple-music",
        title: "Song, With Comma",
        artists: ["The Commas"],
        album: "Album One",
      },
    });
    expect(skipped.reasons).toEqual([
      "missing title, artist or start time",
      "missing title, artist or start time",
    ]);
  });

  it("fails an unknown layout with the headers it found", async () => {
    await expect(
      collect(
        parseApple(file("Apple Music Play Activity.csv", fixture("apple-unknown.csv"))),
      ),
    ).rejects.toMatchObject({
      _tag: "UnsupportedFormat",
      headers: [
        "Event End Timestamp",
        "Song Title",
        "Play Duration Milliseconds",
      ],
    });
  });
});

describe("YouTube Takeout", () => {
  it("keeps YouTube Music entries and strips the Topic suffix", async () => {
    const skipped = skips();
    const plays = await collect(
      parseYouTube(file("watch-history.json", fixture("youtube-takeout.json")), {
        onSkip: skipped.onSkip,
      }),
    );

    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({
      playedAtMs: Date.parse("2023-05-01T12:00:00.000Z"),
      track: {
        service: "youtube-music",
        id: "dQw4w9WgXcQ",
        title: "Around the World",
        artists: ["Daft Punk"],
      },
    });
    expect(skipped.reasons).toEqual(["missing artist", "removed or empty video"]);
  });
});

describe("Everyplay archive", () => {
  it("keeps the track's service and skips a row with no title", async () => {
    const skipped = skips();
    const plays = await collect(
      parseArchive(file("everyplay-archive.json", fixture("archive.json")), {
        onSkip: skipped.onSkip,
      }),
    );

    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({
      playedAtMs: Date.parse("2023-05-01T12:00:00.000Z"),
      msPlayed: 210_000,
      track: {
        service: "spotify",
        id: "4uLU6hMCjMI75M1A2tKUQC",
        durationMs: 243_000,
      },
    });
    expect(skipped.reasons).toEqual(["missing track or start time"]);
  });

  it("detects and reads an archive exported before the rename", async () => {
    const legacy = fixture("archive.json").replace(
      '"everyplay-archive"',
      '"spotistats-archive"',
    );

    expect(detectFormat(sampleOf("legacy-archive.json", legacy))?.kind).toBe(
      "archive",
    );
    expect(await collect(parseArchive(file("legacy-archive.json", legacy)))).toHaveLength(1);
  });
});

describe("generic CSV", () => {
  it("parses the mapped columns and skips rows the mapping cannot use", async () => {
    const skipped = skips();
    const plays = await collect(
      parseCsv(file("history.csv", fixture("generic.csv")), {
        onSkip: skipped.onSkip,
        mapping: {
          title: "title",
          artist: "artist",
          album: "album",
          playedAt: "played_at",
          msPlayed: "ms_played",
        },
      }),
    );

    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({
      playedAtMs: Date.parse("2023-05-01T12:00:00Z"),
      msPlayed: 180_000,
      track: {
        service: "spotify",
        title: "Song, With Comma",
        artists: ["The Commas"],
      },
    });
    expect(skipped.reasons).toHaveLength(2);
  });

  it("refuses a mapping column the file does not have", async () => {
    const payload = file("history.csv", "title,artist\nSong,Artist\n");

    await expect(
      collect(
        parseCsv(payload, {
          mapping: { title: "title", artist: "artist", playedAt: "played_at" },
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "UnsupportedFormat",
      headers: ["title", "artist"],
    });
  });
});
