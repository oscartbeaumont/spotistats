import { normalise } from "~/lib/matching";
import { ServiceId } from "~/api/services";
import type { HistoryPlay, PlayPrecision, TrackRef } from "~/server/services/model";

import {
  asRecord,
  fileTrackId,
  historyPlay,
  parseTimestampMs,
  readNumber,
  readString,
  UnsupportedFormatError,
  type FormatSample,
  type ParseOptions,
} from "../format";

/**
 * An Everyplay archive (T21), uploaded back for a restore.
 *
 * The archive names a service for every track, so unlike a plain CSV its plays
 * keep their real service identity. Only `history` becomes plays here: the
 * playlists and liked tracks are a transfer's source (T20), not history.
 *
 * The archive is a single JSON document with a nested `history` array. It is
 * read whole: the upload cap is 100 MB (ARCHITECTURE §10), and a streaming
 * reader for an arbitrary path inside a document would be more machinery than
 * the size justifies.
 */

const SOURCE = "file:archive" as const;
const VERSION = 1;
/** New exports and the pre-rename Spotistats format share the same v1 shape. */
const archiveFormats = ["everyplay-archive", "spotistats-archive"] as const;
const isArchiveFormat = (value: unknown): boolean =>
  typeof value === "string" &&
  (archiveFormats as readonly string[]).includes(value);

const services = new Set<string>(ServiceId.literals);

export const detect = (sample: FormatSample): boolean =>
  archiveFormats.some((format) => sample.text.includes(format));

const stringList = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item !== "")
    : [];

const trackFor = (
  value: unknown,
): TrackRef | null => {
  const track = asRecord(value);

  if (track === null) return null;

  const service = readString(track, "service");
  const title = readString(track, "title");
  const artists = stringList(track.artists);

  if (service === null || !services.has(service) || title === null || artists.length === 0) {
    return null;
  }

  const id =
    readString(track, "id") ??
    fileTrackId("archive-file", service, normalise(artists[0] ?? ""), normalise(title));

  return {
    service: service as TrackRef["service"],
    id,
    title,
    artists,
    album: readString(track, "album"),
    durationMs: readNumber(track, "durationMs"),
    isrc: readString(track, "isrc"),
    imageUrl: readString(track, "imageUrl"),
    url: readString(track, "url"),
  };
};

export async function* parse(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<HistoryPlay> {
  let document: unknown;

  try {
    document = JSON.parse(await input.text());
  } catch {
    throw new UnsupportedFormatError(
      "The archive is not valid JSON. Upload the file exactly as it was downloaded.",
    );
  }

  const archive = asRecord(document);

  if (archive === null || !isArchiveFormat(readString(archive, "format"))) {
    throw new UnsupportedFormatError(
      "This is not an Everyplay archive.",
    );
  }

  if (readNumber(archive, "version") !== VERSION) {
    throw new UnsupportedFormatError(
      "This archive was made by a newer Everyplay version.",
    );
  }

  const history = archive.history;

  if (!Array.isArray(history)) {
    throw new UnsupportedFormatError(
      "The archive has no history section.",
    );
  }

  for (const value of history) {
    if (options.signal?.aborted === true) return;

    const entry = asRecord(value);
    const track = entry === null ? null : trackFor(entry.track);
    const playedAtMs =
      entry === null
        ? null
        : parseTimestampMs(entry.playedAt ?? entry.playedAtMs);

    if (entry === null || track === null || playedAtMs === null) {
      options.onSkip?.("missing track or start time");
      continue;
    }

    const precision: PlayPrecision =
      readString(entry, "precision") === "approx" ? "approx" : "exact";

    yield historyPlay(track, SOURCE, playedAtMs, {
      msPlayed: readNumber(entry, "msPlayed"),
      precision,
    });
  }
}
