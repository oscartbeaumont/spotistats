import { normalise } from "~/lib/matching";
import type { HistoryPlay, TrackRef } from "~/server/services/model";

import { columnIndex, csvRows, firstRow } from "../csv";
import {
  fileTrackId,
  historyPlay,
  parseTimestampMs,
  UnsupportedFormatError,
  textChunks,
  type FormatSample,
  type ParseOptions,
} from "../format";

/**
 * A generic CSV, mapped by the uploader.
 *
 * There is no universal header set, so T31 collects a mapping and this parser
 * uses it. Title, artist and start time are required; album and played
 * duration are optional. A column the mapping names but the file does not
 * contain fails with every header the file does have.
 *
 * A plain CSV does not usually name a service. The mapping may name one; if it
 * does not, the track is labelled Spotify, because that is the library this
 * app grew out of. The play's source is still `file:csv`, so deleting the
 * import never touches a connected service's history.
 */

const SOURCE = "file:csv" as const;
const DEFAULT_SERVICE = "spotify" as const;

export const headers = (sample: FormatSample): readonly string[] =>
  firstRow(sample.text) ?? [];

export const detect = (sample: FormatSample): boolean => {
  if (/\.csv$/i.test(sample.name)) return true;

  const text = sample.text.trimStart();

  if (text.startsWith("{") || text.startsWith("[")) return false;

  return headers(sample).length >= 2;
};

const indexOf = (
  fileHeaders: readonly string[],
  column: string | null | undefined,
): number => (column === null || column === undefined ? -1 : columnIndex(fileHeaders, column));

export async function* parse(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<HistoryPlay> {
  const mapping = options.mapping;

  if (mapping === undefined) {
    throw new UnsupportedFormatError(
      "Choose which columns hold the title, artist and start time.",
    );
  }

  const rows = csvRows(textChunks(input, options));
  const iterator = rows[Symbol.asyncIterator]();
  const first = await iterator.next();

  if (first.done) {
    throw new UnsupportedFormatError("The CSV file is empty.");
  }

  const fileHeaders = first.value;
  const titleIndex = indexOf(fileHeaders, mapping.title);
  const artistIndex = indexOf(fileHeaders, mapping.artist);
  const playedAtIndex = indexOf(fileHeaders, mapping.playedAt);
  const albumIndex = indexOf(fileHeaders, mapping.album);
  const durationIndex = indexOf(fileHeaders, mapping.msPlayed);

  const missing = [
    [mapping.title, titleIndex],
    [mapping.artist, artistIndex],
    [mapping.playedAt, playedAtIndex],
    ...(mapping.album ? [[mapping.album, albumIndex]] : []),
    ...(mapping.msPlayed ? [[mapping.msPlayed, durationIndex]] : []),
  ].filter(([, index]) => index === -1);

  if (missing.length > 0) {
    throw new UnsupportedFormatError(
      `The CSV is missing the column(s): ${missing.map(([name]) => String(name)).join(", ")}.`,
      fileHeaders,
    );
  }

  const service = mapping.service ?? DEFAULT_SERVICE;

  for (;;) {
    if (options.signal?.aborted === true) return;

    const next = await iterator.next();

    if (next.done) break;

    const row = next.value;
    const title = row[titleIndex]?.trim() ?? "";
    const artist = row[artistIndex]?.trim() ?? "";
    const playedAtMs = parseTimestampMs(row[playedAtIndex] ?? "");

    if (title === "" || artist === "" || playedAtMs === null) {
      options.onSkip?.("missing title, artist or start time");
      continue;
    }

    const album = albumIndex < 0 ? "" : (row[albumIndex]?.trim() ?? "");
    const durationText = durationIndex < 0 ? "" : (row[durationIndex]?.trim() ?? "");
    const duration = durationText === "" ? null : Number(durationText);

    const track: TrackRef = {
      service,
      id: fileTrackId("csv-file", service, normalise(artist), normalise(title)),
      title,
      artists: [artist],
      album: album === "" ? null : album,
      durationMs: null,
    };

    yield historyPlay(track, SOURCE, playedAtMs, {
      msPlayed: duration !== null && Number.isFinite(duration) ? duration : null,
    });
  }
}
