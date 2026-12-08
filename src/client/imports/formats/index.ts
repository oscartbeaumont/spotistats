import type { ImportKind } from "~/api/imports";

import type { FormatSample, ImportFormat } from "../format";
import { detect as detectApple, parse as parseApple } from "./appleActivity";
import { detect as detectArchive, parse as parseArchive } from "./archive";
import {
  detect as detectCsv,
  headers as genericCsvHeaders,
  parse as parseCsv,
} from "./genericCsv";
import {
  detect as detectSpotify,
  parse as parseSpotify,
} from "./spotifyExtended";
import {
  detect as detectYouTube,
  parse as parseYouTube,
} from "./youtubeTakeout";

/**
 * The formats in detection order.
 *
 * Archive and Spotify come first because their content is distinctive; the
 * generic CSV is last because almost anything with commas looks like one.
 * Apple's detector is deliberately broad (its file name is enough) so an Apple
 * export with columns we do not know fails with those headers instead of being
 * offered as a generic mapping.
 */
export const IMPORT_FORMATS: readonly ImportFormat[] = [
  {
    kind: "archive",
    label: "Spotistats archive",
    source: "file:archive",
    detect: detectArchive,
    parse: parseArchive,
  },
  {
    kind: "spotify-extended",
    label: "Spotify extended streaming history",
    source: "file:spotify-extended",
    detect: detectSpotify,
    parse: parseSpotify,
  },
  {
    kind: "youtube-takeout",
    label: "YouTube Takeout watch history",
    source: "file:youtube-takeout",
    detect: detectYouTube,
    parse: parseYouTube,
  },
  {
    kind: "apple-activity",
    label: "Apple Music play activity",
    source: "file:apple-activity",
    detect: detectApple,
    parse: parseApple,
  },
  {
    kind: "csv",
    label: "CSV",
    source: "file:csv",
    detect: detectCsv,
    parse: parseCsv,
  },
];

/** The format for a kind the client already chose; null for an unknown one. */
export const formatFor = (kind: ImportKind): ImportFormat | null =>
  IMPORT_FORMATS.find((format) => format.kind === kind) ?? null;

/** The first format that recognises the sample. */
export const detectFormat = (sample: FormatSample): ImportFormat | null =>
  IMPORT_FORMATS.find((format) => format.detect(sample)) ?? null;

export { genericCsvHeaders };
