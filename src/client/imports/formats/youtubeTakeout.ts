import { normalise } from "~/lib/matching";
import type { HistoryPlay, TrackRef } from "~/server/services/model";

import {
  asRecord,
  fileTrackId,
  historyPlay,
  parseTimestampMs,
  readString,
  textChunks,
  type FormatSample,
  type JsonRecord,
  type ParseOptions,
} from "../format";
import { jsonArrayObjects, parseObject } from "../json";

/**
 * YouTube Takeout's `watch-history.json`.
 *
 * The same file records ordinary YouTube videos, so only entries whose
 * `header` is `"YouTube Music"` are music. Takeout's `time` is when the
 * listen started, which is why the play is exact rather than approximate.
 */

const SOURCE = "file:youtube-takeout" as const;
const WATCHED = /^Watched\s+/i;
const TOPIC_SUFFIX = /\s+-\s+Topic$/i;

export const detect = (sample: FormatSample): boolean => {
  if (/watch-history/i.test(sample.name)) return true;

  return (
    sample.text.includes('"header"') &&
    sample.text.includes('"subtitles"') &&
    /youtube/i.test(sample.text)
  );
};

/** The video id from a watch URL, or null when the URL is not a watch link. */
const videoId = (url: string | null): string | null => {
  if (url === null) return null;

  try {
    return new URL(url).searchParams.get("v");
  } catch {
    return null;
  }
};

const subtitles = (record: JsonRecord): readonly unknown[] => {
  const value = record.subtitles;

  return Array.isArray(value) ? value : [];
};

export async function* parse(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<HistoryPlay> {
  for await (const raw of jsonArrayObjects(textChunks(input, options))) {
    if (options.signal?.aborted === true) return;

    const record = parseObject(raw);

    if (record === null) {
      options.onSkip?.("broken JSON row");
      continue;
    }

    if (readString(record, "header") !== "YouTube Music") continue;

    const watched = readString(record, "title");

    if (watched === null || !WATCHED.test(watched)) {
      options.onSkip?.("missing watch title");
      continue;
    }

    const title = watched.replace(WATCHED, "").trim();

    if (title === "" || /has been removed/i.test(title)) {
      options.onSkip?.("removed or empty video");
      continue;
    }

    const firstSubtitle = asRecord(subtitles(record)[0]);
    const rawArtist = firstSubtitle === null ? null : readString(firstSubtitle, "name");
    const artist = rawArtist?.replace(TOPIC_SUFFIX, "").trim() ?? "";

    if (artist === "") {
      options.onSkip?.("missing artist");
      continue;
    }

    const playedAtMs = parseTimestampMs(record.time);

    if (playedAtMs === null) {
      options.onSkip?.("invalid timestamp");
      continue;
    }

    const url = readString(record, "titleUrl");
    const id = videoId(url) ?? fileTrackId("youtube-file", normalise(artist), normalise(title));

    const track: TrackRef = {
      service: "youtube-music",
      id,
      title,
      artists: [artist],
      album: null,
      durationMs: null,
      url,
    };

    yield historyPlay(track, SOURCE, playedAtMs);
  }
}
