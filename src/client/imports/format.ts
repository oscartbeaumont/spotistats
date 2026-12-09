import type { CsvMapping, ImportKind } from "~/api/imports";
import type {
  HistoryPlay,
  PlayPrecision,
  PlaySource,
  TrackRef,
} from "~/server/services/model";

import { stableHash } from "./hash";

/**
 * The small shared surface every file format implements.
 *
 * Parsers only ever see a `Blob`, so the browser's file object (which may be
 * disk-backed) is streamed rather than read into one string. The Worker entry,
 * the format registry and the tests all speak these types.
 */

/** What detection gets to see: a bounded prefix plus the file's name. */
export interface FormatSample {
  readonly name: string;
  /** The prefix decoded as text; binary formats ignore it. */
  readonly text: string;
  readonly bytes: Uint8Array;
}

export interface ParseOptions {
  /** Present for a generic CSV, whose headers are the uploader's own. */
  readonly mapping?: CsvMapping;
  /** Called for every row that cannot become a play, so the UI can count it. */
  readonly onSkip?: (reason: string) => void;
  /** Fraction of the file consumed, for the progress bar. */
  readonly onProgress?: (fraction: number) => void;
  /** Set when the run is cancelled; generators return without yielding more. */
  readonly signal?: AbortSignal;
}

export interface ImportFormat {
  readonly kind: ImportKind;
  readonly label: string;
  readonly source: PlaySource;
  detect(sample: FormatSample): boolean;
  parse(input: Blob, options?: ParseOptions): AsyncIterable<HistoryPlay>;
}

/**
 * The format could not be recognised, or an Apple/generic CSV did not have the
 * columns it needs. It carries the headers that were found so the UI can list
 * them instead of saying "invalid file".
 */
export class UnsupportedFormatError extends Error {
  readonly _tag = "UnsupportedFormat";

  constructor(
    message: string,
    readonly headers: readonly string[] = [],
  ) {
    super(message);
    this.name = "UnsupportedFormatError";
  }
}

/**
 * The JSON value a parser can meet.
 *
 * It is a concrete union rather than `unknown` so every field read is checked
 * against a known shape; an untrusted document is narrowed once at the top and
 * each row is validated by the helpers below.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonRecord = Readonly<Record<string, JsonValue>>;

export const asRecord = (value: unknown): JsonRecord | null => {
  // SAFETY: JSON.parse only produces objects made of JSON values, and the
  // caller has already established that this one is an object.
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as JsonRecord;
  }

  return null;
};

const nonEmpty = (value: unknown): string | null => {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
};

/** A trimmed non-empty string field, or null when it is absent or blank. */
export const readString = (record: JsonRecord, key: string): string | null =>
  nonEmpty(record[key]);

export const readNumber = (record: JsonRecord, key: string): number | null => {
  const value = record[key];

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== "string" || value.trim() === "") return null;

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * A timestamp from a file, which may be ISO text, a date string or an epoch.
 *
 * Ten-digit epochs are seconds and thirteen-digit ones milliseconds, which
 * covers every CSV mapping a person is likely to have. Everything else goes
 * through `Date.parse`; a value it cannot read is a skipped row, not a crash.
 */
export const parseTimestampMs = (value: unknown): number | null => {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;

    return value < 100_000_000_000 ? Math.round(value * 1_000) : Math.round(value);
  }

  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  if (trimmed === "") return null;

  if (/^\d{10,13}$/.test(trimmed)) {
    const numeric = Number(trimmed);

    return trimmed.length <= 10 ? numeric * 1_000 : numeric;
  }

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return parseTimestampMs(Number(trimmed));
  }

  const parsed = Date.parse(trimmed);

  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * A track id for a file that carries no catalog id.
 *
 * It is prefixed so it can never be mistaken for a real service id, and the
 * hash makes the same song resolve to one row across repeated imports.
 */
export const fileTrackId = (prefix: string, ...parts: readonly string[]): string =>
  `${prefix}:${stableHash(...parts)}`;

/**
 * The play id that makes re-uploading a file idempotent.
 *
 * `source` is part of it because the UserStore keys plays by source, and the
 * track key is the same string used to resolve the track; together with the
 * start timestamp they identify one listen.
 */
export const playIdentity = (
  source: PlaySource,
  track: Pick<TrackRef, "service" | "id">,
  playedAtMs: number,
): string => stableHash(source, track.service, track.id, playedAtMs);

/** Builds the shared `HistoryPlay` shape so every format produces the same one. */
export const historyPlay = (
  track: TrackRef,
  source: PlaySource,
  playedAtMs: number,
  options: {
    readonly msPlayed?: number | null;
    readonly precision?: PlayPrecision;
  } = {},
): HistoryPlay => ({
  track,
  playedAtMs,
  msPlayed: options.msPlayed ?? null,
  precision: options.precision ?? "exact",
  sourcePlayId: playIdentity(source, track, playedAtMs),
});

/** The first bytes of a file shape, including whether it starts like a zip. */
export const sampleIsZip = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 &&
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
  (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);

/**
 * Streams a Blob as decoded text.
 *
 * `TextDecoder` is kept across chunks so a multi-byte character split by the
 * network is not corrupted. Progress is reported in file bytes, which is the
 * only total a zip can know before it is decompressed.
 */
export async function* textChunks(
  input: Blob,
  options: ParseOptions = {},
): AsyncGenerator<string> {
  const reader = input.stream().getReader();
  const decoder = new TextDecoder();
  let read = 0;

  try {
    for (;;) {
      if (options.signal?.aborted === true) return;

      const { done, value } = await reader.read();

      if (done) break;

      read += value.byteLength;
      options.onProgress?.(
        input.size > 0 ? Math.min(read / input.size, 1) : 0,
      );

      const text = decoder.decode(value, { stream: true });

      if (text !== "") yield text;
    }

    const tail = decoder.decode();

    if (tail !== "") yield tail;
  } finally {
    reader.releaseLock();
  }
}
