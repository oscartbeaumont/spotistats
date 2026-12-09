import { normalise } from "~/lib/matching";
import type { HistoryPlay, TrackRef } from "~/server/services/model";

import { columnIndex, csvRows, firstRow } from "../csv";
import {
  fileTrackId,
  historyPlay,
  parseTimestampMs,
  textChunks,
  UnsupportedFormatError,
  type FormatSample,
  type ParseOptions,
} from "../format";

/**
 * Apple Music's `Apple Music Play Activity.csv`.
 *
 * Apple has renamed columns between iOS releases, so this is entirely
 * header-driven: each column is looked up by a list of names it has used. The
 * required set is small (start time, song, artist, event type); if it is not
 * there the import fails with the headers that were found rather than guessing
 * at a column. Only `PLAY_END` rows are listens; the matching `PLAY_START`
 * rows would otherwise duplicate every play.
 */

const SOURCE = "file:apple-activity" as const;

const TIMESTAMP_COLUMNS = ["Event Start Timestamp"] as const;
const TITLE_COLUMNS = ["Song Name"] as const;
const ARTIST_COLUMNS = [
  "Container Artist Name",
  "Artist Name",
  "Song Artist",
  "Artist",
] as const;
const ALBUM_COLUMNS = ["Album Name", "Container Album Name"] as const;
const DURATION_COLUMNS = ["Play Duration Milliseconds"] as const;
const EVENT_COLUMNS = ["Event Type"] as const;

export const detect = (sample: FormatSample): boolean => {
  if (!/\.csv$/i.test(sample.name)) {
    const header = firstRow(sample.text);
    const text = header?.join(",").toLowerCase() ?? "";

    return (
      text.includes("event start timestamp") &&
      text.includes("song name") &&
      text.includes("event type")
    );
  }

  if (/apple/i.test(sample.name)) return true;

  const header = firstRow(sample.text)?.join(",").toLowerCase() ?? "";

  return (
    header.includes("event start timestamp") ||
    (header.includes("event type") && header.includes("song name"))
  );
};

/** Apple writes `PLAY_END`; tolerate spacing and case drift. */
const isPlayEnd = (value: string | undefined): boolean =>
  (value ?? "").toUpperCase().replaceAll(/[^A-Z]/g, "") === "PLAYEND";

const cell = (row: readonly string[], index: number): string | undefined =>
  index < 0 ? undefined : row[index];

const optionalIndex = (
  headers: readonly string[],
  names: readonly string[],
): number => columnIndex(headers, ...names);

export async function* parse(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<HistoryPlay> {
  const rows = csvRows(textChunks(input, options));
  const iterator = rows[Symbol.asyncIterator]();
  const first = await iterator.next();

  if (first.done) {
    throw new UnsupportedFormatError("The CSV file is empty.");
  }

  const headers = first.value;
  const timestampIndex = optionalIndex(headers, TIMESTAMP_COLUMNS);
  const titleIndex = optionalIndex(headers, TITLE_COLUMNS);
  const artistIndex = optionalIndex(headers, ARTIST_COLUMNS);
  const eventIndex = optionalIndex(headers, EVENT_COLUMNS);

  if (
    timestampIndex < 0 ||
    titleIndex < 0 ||
    artistIndex < 0 ||
    eventIndex < 0
  ) {
    throw new UnsupportedFormatError(
      "This Apple Music CSV does not have the columns a play needs.",
      headers,
    );
  }

  const albumIndex = optionalIndex(headers, ALBUM_COLUMNS);
  const durationIndex = optionalIndex(headers, DURATION_COLUMNS);

  for (;;) {
    if (options.signal?.aborted === true) return;

    const next = await iterator.next();

    if (next.done) break;

    const row = next.value;

    if (!isPlayEnd(cell(row, eventIndex))) continue;

    const title = cell(row, titleIndex)?.trim() ?? "";
    const artist = cell(row, artistIndex)?.trim() ?? "";
    const playedAtMs = parseTimestampMs(cell(row, timestampIndex) ?? "");

    if (title === "" || artist === "" || playedAtMs === null) {
      options.onSkip?.("missing title, artist or start time");
      continue;
    }

    const album = cell(row, albumIndex)?.trim() ?? "";
    const durationText = cell(row, durationIndex)?.trim() ?? "";
    const parsedDuration = durationText === "" ? null : Number(durationText);
    const msPlayed =
      parsedDuration !== null && Number.isFinite(parsedDuration)
        ? parsedDuration
        : null;

    const track: TrackRef = {
      service: "apple-music",
      id: fileTrackId("apple-file", normalise(artist), normalise(title)),
      title,
      artists: [artist],
      album: album === "" ? null : album,
      durationMs: null,
    };

    yield historyPlay(track, SOURCE, playedAtMs, { msPlayed });
  }
}
