import JSZip from "jszip";

import { normalise } from "~/lib/matching";
import type { HistoryPlay, TrackRef } from "~/server/services/model";

import {
  fileTrackId,
  historyPlay,
  parseTimestampMs,
  readNumber,
  readString,
  sampleIsZip,
  textChunks,
  UnsupportedFormatError,
  type FormatSample,
  type JsonRecord,
  type ParseOptions,
} from "../format";
import { jsonArrayObjects, parseObject } from "../json";

/**
 * Spotify's extended streaming history.
 *
 * Spotify hands this out as a zip of `Streaming_History_Audio_*.json` files,
 * and some tools hand the JSON out directly. Both are accepted.
 *
 * `ts` is when the listen *ended*, and the UserStore turns that into a start
 * time using `ms_played`, which is closer than the catalog duration. Rows with
 * no track name are podcasts, and Spotify itself does not count a play under
 * 30 seconds, so both are skipped exactly as ARCHITECTURE §7.4 says.
 */

const SOURCE = "file:spotify-extended" as const;
const HISTORY_FILE = /Streaming_History_Audio.*\.json$/i;
const SHORT_LISTEN_MS = 30_000;

export const detect = (sample: FormatSample): boolean => {
  if (sampleIsZip(sample.bytes)) return true;

  if (/\.json$/i.test(sample.name) && /streaming[_-]?history/i.test(sample.name)) {
    return true;
  }

  const text = sample.text.trimStart();

  return (
    text.startsWith("[") &&
    (sample.text.includes("master_metadata_track_name") ||
      sample.text.includes("spotify_track_uri"))
  );
};

const trackFor = (record: JsonRecord): TrackRef | null => {
  const title = readString(record, "master_metadata_track_name");
  const artist = readString(record, "master_metadata_album_artist_name");

  if (title === null || artist === null) return null;

  const uri = readString(record, "spotify_track_uri");
  const prefix = "spotify:track:";

  return {
    service: "spotify",
    // A local-file play has no Spotify id; the hash still resolves repeats.
    id: uri?.startsWith(prefix)
      ? uri.slice(prefix.length)
      : fileTrackId("spotify-file", normalise(artist), normalise(title)),
    title,
    artists: [artist],
    album: readString(record, "master_metadata_album_album_name"),
    durationMs: null,
  };
};

/** Converts one exported row, or reports why it is not a play. */
const toPlay = (
  record: JsonRecord,
  options: ParseOptions,
): HistoryPlay | null => {
  const track = trackFor(record);

  if (track === null) {
    options.onSkip?.("podcast or missing track metadata");
    return null;
  }

  const playedAtMs = parseTimestampMs(record.ts);

  if (playedAtMs === null) {
    options.onSkip?.("invalid timestamp");
    return null;
  }

  const msPlayed = readNumber(record, "ms_played");

  if (msPlayed !== null && msPlayed < SHORT_LISTEN_MS) {
    options.onSkip?.("shorter than 30 seconds");
    return null;
  }

  return historyPlay(track, SOURCE, playedAtMs, { msPlayed });
};

/** The JSZip runtime offers this; its typings leave it off the object. */
interface StreamingEntry {
  internalStream(type: "string"): JSZip.JSZipStreamHelper<string>;
}

/**
 * Streams one zip entry as text.
 *
 * `asAsync("string")` would decompress the whole entry first. Spotify's biggest
 * yearly file is tens of megabytes on its own, so the parser reads it through
 * JSZip's internal stream and only keeps a few chunks queued.
 */
function entryText(
  entry: JSZip.JSZipObject,
  onProgress: ((fraction: number) => void) | undefined,
): AsyncIterable<string> {
  // SAFETY: JSZip's runtime has internalStream on every file object; the
  // published typings only expose it on the archive.
  const stream = (entry as JSZip.JSZipObject & StreamingEntry).internalStream(
    "string",
  );

  return {
    [Symbol.asyncIterator]() {
      const queue: string[] = [];
      let ended = false;
      let failure: Error | null = null;
      let wake: (() => void) | null = null;
      let started = false;

      const notify = () => {
        const resolve = wake;
        wake = null;
        resolve?.();
      };

      const start = () => {
        if (started) return;

        started = true;
        stream.on("data", (chunk, metadata) => {
          onProgress?.(Math.min(metadata.percent / 100, 1));
          queue.push(chunk);

          if (queue.length >= 16) stream.pause();

          notify();
        });
        stream.on("end", () => {
          ended = true;
          notify();
        });
        stream.on("error", (cause) => {
          failure = cause;
          ended = true;
          notify();
        });

        // StreamHelper starts paused; the listeners above must be attached
        // before the first chunk can arrive.
        stream.resume();
      };

      const iterator: AsyncIterator<string> = {
        async next() {
          start();

          while (queue.length === 0 && !ended) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }

          if (failure !== null) throw failure;

          const value = queue.shift();

          if (value === undefined) {
            return { done: true, value: undefined };
          }

          if (queue.length < 4) stream.resume();

          return { done: false, value };
        },
        async return() {
          // The consumer stopped early (a cancel); stop decompressing instead
          // of filling an unread queue.
          stream.pause();
          ended = true;

          return { done: true, value: undefined };
        },
      };

      return iterator;
    },
  };
}

async function* parseZip(
  input: Blob,
  options: ParseOptions,
): AsyncGenerator<HistoryPlay> {
  const archive = await JSZip.loadAsync(input);
  const entries = archive.file(HISTORY_FILE).sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  if (entries.length === 0) {
    throw new UnsupportedFormatError(
      "The zip has no Spotify streaming history files.",
      Object.keys(archive.files),
    );
  }

  for (const [index, entry] of entries.entries()) {
    const chunks = entryText(entry, (fraction) => {
      options.onProgress?.((index + fraction) / entries.length);
    });

    for await (const raw of jsonArrayObjects(chunks)) {
      if (options.signal?.aborted === true) return;

      const record = parseObject(raw);

      if (record === null) {
        options.onSkip?.("broken JSON row");
        continue;
      }

      const play = toPlay(record, options);

      if (play !== null) yield play;
    }
  }
}

async function* parseJson(
  input: Blob,
  options: ParseOptions,
): AsyncGenerator<HistoryPlay> {
  for await (const raw of jsonArrayObjects(textChunks(input, options))) {
    if (options.signal?.aborted === true) return;

    const record = parseObject(raw);

    if (record === null) {
      options.onSkip?.("broken JSON row");
      continue;
    }

    const play = toPlay(record, options);

    if (play !== null) yield play;
  }
}

export async function* parse(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<HistoryPlay> {
  const magic = new Uint8Array(await input.slice(0, 4).arrayBuffer());

  if (sampleIsZip(magic)) {
    yield* parseZip(input, options);

    return;
  }

  yield* parseJson(input, options);
}
