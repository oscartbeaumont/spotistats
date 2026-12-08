import type { ServiceId } from "~/api";

/**
 * Track matching (ARCHITECTURE §7.1).
 *
 * Transfers have to answer "is this the same recording?" across services that
 * share no ids. This module is the pure half of that answer: it normalises
 * names, reads version labels, compares strings and scores a candidate. The
 * server-side matcher (`src/server/matching/matcher.ts`) is the only caller
 * that talks to a catalog, so every rule about what counts as close can be
 * tested without a network.
 *
 * The UserStore also uses `normalise` for `tracks.norm_key` (T06), which is
 * why it lives in `src/lib` rather than beside the matcher.
 */

/** Parenthesised featuring credits, e.g. `(feat. Someone)` or `[with X]`. */
const featuredCredit = /[([{]\s*(?:feat\.?|ft\.?|featuring|with)\b[^)\]}]*[)\]}]/gi;

/** Trailing featuring credits, e.g. `Song - feat. Someone`. */
const trailingFeatured = /\s+[-–—]\s+(?:feat\.?|ft\.?|featuring|with)\b.*$/i;

/**
 * Bare trailing credits, e.g. an artist string of `M83 feat. Someone`.
 * "with" is left alone here because it is often part of the title itself.
 */
const trailingCredit = /\s+(?:feat\.?|ft\.?|featuring)\b.*$/i;

/**
 * The version labels that change a recording rather than just its packaging.
 *
 * They are stripped from the comparison key (so "Song (Live)" still compares
 * to "Song") and read back by `versionFlags`, because a live take and a studio
 * take are different recordings even though they share a title.
 */
const versionWords =
  "(?:remaster(?:ed)?|radio edit|edit|live|remix|acoustic|instrumental|karaoke|cover|sped up|slowed|demo|version)";

/** A label that starts with a version word, e.g. `Remastered 2011`. */
const versionLabelStart = new RegExp(`^(?:\\d{4}\\s+)?${versionWords}\\b`, "i");

/**
 * "Version" ends plenty of labels that do not start with a word the table
 * knows, and all of them describe the packaging: "(Taylor's Version)" is a
 * re-recording of the same song, "(Album Version)" is the plain one.
 */
const versionLabelEnd = /\bversion$/i;

/** Whether one labelled segment names a version rather than the title. */
const isVersionLabel = (value: string): boolean => {
  const label = value.trim();

  return label !== "" && (versionLabelStart.test(label) || versionLabelEnd.test(label));
};

/** Parenthetical or bracketed version labels, e.g. `(Remastered)`. */
const versionGroup = /[([{]([^)\]}]*)[)\]}]/g;

/** Trailing version labels, e.g. `Song - 2011 Remaster` or `Song - Taylor's Version`. */
const versionSuffix = new RegExp(
  `\\s+[-–—]\\s+(?:\\d{4}\\s+)?${versionWords}\\b.*$`,
  "i",
);
const trailingVersionLabel = /\s+[-–—]\s+[^-–—]*\bversion$/i;

const punctuation = /[^\p{L}\p{N}]+/gu;

/**
 * Reduces a title or artist to a comparison key.
 *
 * NFKD plus the combining-mark strip keeps non-Latin scripts intact while
 * folding accents; everything else removes the noise that varies between
 * services (featuring credits, remaster labels, punctuation, case).
 */
export const normalise = (value: string): string =>
  value
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    // An apostrophe joins two halves of one word ("don't" → "dont"); any other
    // punctuation separates words, which is what the token set wants.
    .replaceAll(/['’]/g, "")
    .replaceAll("&", " and ")
    .replaceAll(featuredCredit, " ")
    .replace(trailingFeatured, "")
    .replace(trailingCredit, " ")
    .replaceAll(versionGroup, (match, label: string) =>
      isVersionLabel(label) ? " " : match,
    )
    .replace(versionSuffix, "")
    .replace(trailingVersionLabel, "")
    .replaceAll(punctuation, " ")
    .trim()
    .replaceAll(/\s+/g, " ");

/** Every version label the matcher distinguishes. */
export const versionFlagNames = [
  "live",
  "remix",
  "acoustic",
  "instrumental",
  "karaoke",
  "cover",
  "sped up",
  "slowed",
  "remaster",
  "edit",
  "demo",
] as const;

export type VersionFlag = (typeof versionFlagNames)[number];

/**
 * How a label is recognised. Each one is anchored at the start of the label so
 * a song called "Live Forever" is not mistaken for a live recording, and a
 * parenthetical like "(I Live for You)" is left as part of the title.
 */
const flagPatterns = [
  ["remaster", /^(?:\d{4}\s+)?remaster(?:ed)?\b/i],
  ["live", /^live\b/i],
  ["remix", /^remix\b/i],
  ["acoustic", /^acoustic\b/i],
  ["instrumental", /^instrumental\b/i],
  ["karaoke", /^karaoke\b/i],
  ["cover", /^cover\b/i],
  ["sped up", /^sped\s*up\b/i],
  ["slowed", /^slowed\b/i],
  ["demo", /^demo\b/i],
  ["edit", /^(?:radio\s+)?edit\b/i],
] as const satisfies ReadonlyArray<readonly [VersionFlag, RegExp]>;

/**
 * The label text in a name: every parenthetical group plus a trailing
 * ` - Something` segment. Only the labels are searched, so words that appear
 * in the title proper never become flags.
 */
const versionLabels = (value: string): string[] => {
  const labels: string[] = [];

  for (const match of value.matchAll(/[([{]([^)\]}]*)[)\]}]/g)) {
    const label = match[1]?.trim();

    if (label !== undefined && label !== "") labels.push(label);
  }

  const trailing = /\s+[-–—]\s+([^-–—]+)$/.exec(value);
  const segment = trailing?.[1]?.trim();

  if (segment !== undefined && segment !== "") labels.push(segment);

  return labels;
};

/** Which versions of a recording a name names, e.g. `{live}` for "Song (Live)". */
export const versionFlags = (value: string): ReadonlySet<VersionFlag> => {
  const flags = new Set<VersionFlag>();

  for (const label of versionLabels(value)) {
    for (const [flag, pattern] of flagPatterns) {
      if (pattern.test(label)) flags.add(flag);
    }
  }

  return flags;
};

/**
 * Remaster and edit labels describe the same performance, so a mismatch on
 * them is not a mismatch at all. Every other flag changes the recording, and
 * each one that differs costs a quarter of the score. The cap keeps one very
 * decorated title from being scored as entirely unrelated.
 */
const flagPenalty = (
  source: ReadonlySet<VersionFlag>,
  candidate: ReadonlySet<VersionFlag>,
): number => {
  let mismatches = 0;

  for (const flag of versionFlagNames) {
    if (flag === "remaster" || flag === "edit") continue;
    if (source.has(flag) !== candidate.has(flag)) mismatches += 1;
  }

  return Math.min(0.5, mismatches * 0.25);
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Jaro similarity over two strings, in code units.
 *
 * Code units rather than code points: identical scripts compare identically
 * either way, and a surrogate pair can only ever match itself.
 */
const jaro = (left: string, right: string): number => {
  if (left === right) return 1;

  const leftLength = left.length;
  const rightLength = right.length;

  if (leftLength === 0 || rightLength === 0) return 0;

  const window = Math.max(
    0,
    Math.floor(Math.max(leftLength, rightLength) / 2) - 1,
  );
  const leftMatched = new Array<boolean>(leftLength).fill(false);
  const rightMatched = new Array<boolean>(rightLength).fill(false);
  let matches = 0;

  for (let i = 0; i < leftLength; i += 1) {
    const code = left.charCodeAt(i);
    const start = Math.max(0, i - window);
    const end = Math.min(i + window + 1, rightLength);

    for (let j = start; j < end; j += 1) {
      if (rightMatched[j] || right.charCodeAt(j) !== code) continue;

      leftMatched[i] = true;
      rightMatched[j] = true;
      matches += 1;
      break;
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let j = 0;

  for (let i = 0; i < leftLength; i += 1) {
    if (!leftMatched[i]) continue;

    while (!rightMatched[j]) j += 1;
    if (left.charCodeAt(i) !== right.charCodeAt(j)) transpositions += 1;
    j += 1;
  }

  return (
    (matches / leftLength +
      matches / rightLength +
      (matches - transpositions / 2) / matches) /
    3
  );
};

/** Jaro-Winkler: Jaro with a boost for a shared prefix, which names often have. */
const jaroWinkler = (left: string, right: string): number => {
  const base = jaro(left, right);

  if (base <= 0.7) return base;

  let prefix = 0;

  while (
    prefix < 4 &&
    prefix < left.length &&
    prefix < right.length &&
    left.charCodeAt(prefix) === right.charCodeAt(prefix)
  ) {
    prefix += 1;
  }

  return prefix === 0 ? base : Math.min(1, base + prefix * 0.1 * (1 - base));
};

const bestTokenMatch = (token: string, tokens: readonly string[]): number =>
  tokens.reduce((best, other) => Math.max(best, jaroWinkler(token, other)), 0);

/**
 * Token-set Jaro-Winkler.
 *
 * Every token of one name is matched against its best partner in the other,
 * and the two directions are pooled by token count. That makes word order,
 * added featured artists and a missing "the" cost little, while an entirely
 * different title still scores near zero.
 */
export const similarity = (left: string, right: string): number => {
  const a = normalise(left);
  const b = normalise(right);

  if (a === b) return 1;
  if (a === "" || b === "") return 0;

  const aTokens = a.split(" ");
  const bTokens = b.split(" ");
  const forward = aTokens.reduce(
    (sum, token) => sum + bestTokenMatch(token, bTokens),
    0,
  );
  const backward = bTokens.reduce(
    (sum, token) => sum + bestTokenMatch(token, aTokens),
    0,
  );

  return clamp01((forward + backward) / (aTokens.length + bTokens.length));
};

/** What the matcher needs to know about a track, from either side. */
export interface MatchSubject {
  readonly title: string;
  /** Display names, primary artist first. */
  readonly artists: readonly string[];
  readonly album?: string | null;
  readonly durationMs?: number | null;
  readonly isrc?: string | null;
}

/** A candidate from the target catalog, with whatever extra the service gave. */
export interface MatchCandidate extends MatchSubject {
  /** Present on a catalog result, so YouTube heuristics know when to apply. */
  readonly service?: ServiceId;
  /** The uploader or channel, for a YouTube result. */
  readonly channel?: string | null;
  /** 0 to 100 where the catalog reports one; only used to break ties. */
  readonly popularity?: number | null;
}

/**
 * Duration closeness: identical within three seconds, then linear to zero over
 * the next twenty-seven. Services round durations differently, so three
 * seconds is noise; a minute is a different recording or a different track.
 * Unknown durations are neutral rather than a penalty, because a missing value
 * says nothing about the match.
 */
export const durationCloseness = (
  left: number | null | undefined,
  right: number | null | undefined,
): number => {
  if (left === null || left === undefined) return 0.5;
  if (right === null || right === undefined) return 0.5;
  if (left <= 0 || right <= 0) return 0.5;

  const delta = Math.abs(left - right);

  if (delta <= 3_000) return 1;

  return clamp01(1 - (delta - 3_000) / 27_000);
};

/** An unknown album is neutral, like an unknown duration. */
const albumCloseness = (
  left: string | null | undefined,
  right: string | null | undefined,
): number => {
  if (left === null || left === undefined || left === "") return 0.5;
  if (right === null || right === undefined || right === "") return 0.5;

  return similarity(left, right);
};

/**
 * The best primary-artist match.
 *
 * Each side's primary artist is compared to every artist on the other side,
 * and the better direction wins. That covers the common difference where one
 * service lists "A feat. X" as two artists and the other as one, or where the
 * same track is credited to a different lead depending on the release.
 */
const bestArtistSimilarity = (
  source: readonly string[],
  candidate: readonly string[],
): number => {
  const sourcePrimary = source[0];
  const candidatePrimary = candidate[0];

  if (sourcePrimary === undefined || candidatePrimary === undefined) return 0;

  const fromSource = Math.max(
    ...candidate.map((artist) => similarity(sourcePrimary, artist)),
  );
  const fromCandidate = Math.max(
    ...source.map((artist) => similarity(candidatePrimary, artist)),
  );

  return Math.max(fromSource, fromCandidate);
};

/** Normalises an ISRC for comparison; `null` when there is nothing to compare. */
export const normaliseIsrc = (isrc: string | null | undefined): string | null => {
  if (isrc === null || isrc === undefined) return null;

  const compact = isrc.toUpperCase().replaceAll(/[^A-Z0-9]/g, "");

  return compact.length === 0 ? null : compact;
};

/** Whether two ISRCs identify the same recording. */
export const isrcMatches = (
  left: string | null | undefined,
  right: string | null | undefined,
): boolean => {
  const a = normaliseIsrc(left);
  const b = normaliseIsrc(right);

  return a !== null && b !== null && a === b;
};

const officialAudio = /\bofficial\s+audio\b|\baudio\s+only\b/i;
const officialVideo =
  /\bofficial\s+(?:music\s+)?video\b|\bmusic\s+video\b|\bofficial\s+visuali[sz]er\b/i;

/** Bracketed or trailing markers that describe the upload, not the song. */
const uploadMarkers =
  /[([{][^)\]}]*\b(?:official\s+(?:music\s+)?(?:audio|video|visuali[sz]er)|audio|lyrics?|visuali[sz]er|music video)[^)\]}]*[)\]}]/gi;
const trailingUploadMarker =
  /\s*[-–—|]\s*(?:official\s+)?(?:music\s+)?(?:audio|video|lyric video|lyrics|visuali[sz]er)\s*$/i;
const topicChannel = /\s*[-–—]\s*topic$/i;

export interface ParsedYoutubeTitle {
  /** The song title, without the artist prefix or the upload markers. */
  readonly title: string;
  /** The artist named in the title or by a Topic channel, when there is one. */
  readonly artist: string | null;
  /** The upload says it is the official audio, the closest match to a recording. */
  readonly audio: boolean;
  /** The upload is a video version, which sounds different from the track. */
  readonly video: boolean;
}

/**
 * Reads a YouTube upload's title the way a person does.
 *
 * YouTube has no artist field: a Topic channel is the artist plus " - Topic",
 * and every other uploader tends to put "Artist - Song" in the title. Both are
 * parsed here so "Artist - Song (Official Audio)" compares as Song by Artist
 * rather than as an unrelated string.
 */
export const parseYoutubeTitle = (
  value: string,
  channel: string | null = null,
): ParsedYoutubeTitle => {
  const audio = officialAudio.test(value);
  const video = officialVideo.test(value);
  let title = value
    .replaceAll(uploadMarkers, " ")
    .replace(trailingUploadMarker, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  let artist: string | null = null;
  const cleanChannel = channel?.trim() ?? "";
  const topicArtist = topicChannel.test(cleanChannel)
    ? cleanChannel.replace(topicChannel, "").trim()
    : null;
  // The first dash separates artist from title; a later one ("Song - Part 2")
  // stays in the title. A version label on the right means there was no artist
  // prefix at all, just "Song - Remastered".
  const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  const left = split?.[1]?.trim();
  const right = split?.[2]?.trim();
  const splitIsArtist =
    left !== undefined &&
    right !== undefined &&
    left !== "" &&
    right !== "" &&
    !isVersionLabel(right);

  if (topicArtist !== null && topicArtist !== "") {
    artist = topicArtist;

    // Topic channels often keep the uploader's "Artist - " prefix in the
    // title. It names the same artist, so it is safe to remove.
    if (splitIsArtist && normalise(left) === normalise(topicArtist)) {
      title = right;
    }
  } else if (splitIsArtist) {
    artist = left;
    title = right;
  }

  if (artist === "") artist = null;

  return { title, artist, audio, video };
};

/**
 * The uploader a YouTube result names.
 *
 * A catalog result is a `TrackRef`, which has no channel field: YouTube's
 * catalog puts the uploader in the first artist, so "Aster - Topic" arrives as
 * an artist name. Reading it as the channel is what lets the Topic convention
 * apply to real results rather than only to hand-built test candidates.
 */
const candidateChannel = (candidate: MatchCandidate): string | null =>
  candidate.channel ?? candidate.artists[0] ?? null;

/** How much the upload description suggests this is the recording itself. */
const youtubeQuality = (candidate: MatchCandidate): number => {
  if (candidate.service !== "youtube-music") return 0;

  const channel = candidateChannel(candidate);
  const parsed = parseYoutubeTitle(candidate.title, channel);

  return parsed.audio || (channel !== null && topicChannel.test(channel)) ? 1 : 0;
};

/** A candidate as the scorer should read it, with the packaging removed. */
interface CandidateView {
  readonly title: string;
  readonly artists: readonly string[];
}

/**
 * A candidate as the scorer should read it: YouTube titles parsed first.
 *
 * The raw uploader stays in `artists` only when it carries information the
 * parsed artist does not: a Topic channel's "Artist - Topic" is replaced by
 * the artist it names, so "aster topic" never competes with "aster" in the
 * artist score.
 */
const candidateView = (candidate: MatchCandidate): CandidateView => {
  if (candidate.service !== "youtube-music") {
    return { title: candidate.title, artists: candidate.artists };
  }

  const channel = candidateChannel(candidate);
  const parsed = parseYoutubeTitle(candidate.title, channel);
  const parsedName = parsed.artist === null ? null : normalise(parsed.artist);
  const topicName =
    channel !== null && topicChannel.test(channel) ? normalise(channel) : null;

  const rest = candidate.artists.filter((artist) => {
    const name = normalise(artist);

    return name !== parsedName && name !== topicName;
  });

  return {
    title: parsed.title,
    artists: parsed.artist === null ? rest : [parsed.artist, ...rest],
  };
};

/**
 * How well a candidate matches the track being moved, from 0 to 1.
 *
 * Weights are fixed by ARCHITECTURE §7.1: title 0.50, primary artist 0.30,
 * duration 0.15, album 0.05, minus a penalty for each version flag that
 * differs. ISRC equality short-circuits to a perfect score because it names
 * the recording, not merely the words.
 */
export const score = (source: MatchSubject, candidate: MatchCandidate): number => {
  if (isrcMatches(source.isrc, candidate.isrc)) return 1;

  const view = candidateView(candidate);
  const title = similarity(source.title, view.title);
  const artist = bestArtistSimilarity(source.artists, view.artists);
  const duration = durationCloseness(source.durationMs, candidate.durationMs);
  const album = albumCloseness(source.album, candidate.album);
  const flags =
    flagPenalty(versionFlags(source.title), versionFlags(view.title)) +
    (candidate.service === "youtube-music" && officialVideo.test(candidate.title)
      ? 0.05
      : 0);

  return clamp01(
    0.5 * title + 0.3 * artist + 0.15 * duration + 0.05 * album - flags,
  );
};

/** Which confidence band a score falls into (ARCHITECTURE §7.1). */
export const matchBuckets = ["confident", "review", "missing"] as const;

export type MatchBucket = (typeof matchBuckets)[number];

export const bucket = (value: number): MatchBucket => {
  if (value >= 0.9) return "confident";
  if (value >= 0.7) return "review";

  return "missing";
};

export interface ScoredCandidate<C extends MatchCandidate = MatchCandidate> {
  readonly candidate: C;
  readonly score: number;
}

const durationDelta = (
  source: MatchSubject,
  candidate: MatchCandidate,
): number => {
  const left = source.durationMs;
  const right = candidate.durationMs;

  if (left === null || left === undefined) return Number.POSITIVE_INFINITY;
  if (right === null || right === undefined) return Number.POSITIVE_INFINITY;

  return Math.abs(left - right);
};

/**
 * Orders candidates best first.
 *
 * Score decides, and ties are broken by the evidence that survives a rematch:
 * a candidate that carries an ISRC can be re-checked, a closer duration is a
 * stronger signal than a search rank, and popularity only separates otherwise
 * identical results. The original order is the last resort so equal evidence
 * stays stable.
 */
export const rankCandidates = <C extends MatchCandidate>(
  source: MatchSubject,
  candidates: readonly C[],
): ScoredCandidate<C>[] =>
  candidates
    .map((candidate, index) => ({
      candidate,
      index,
      score: score(source, candidate),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;

      const aHasIsrc = normaliseIsrc(a.candidate.isrc) === null ? 0 : 1;
      const bHasIsrc = normaliseIsrc(b.candidate.isrc) === null ? 0 : 1;

      if (aHasIsrc !== bHasIsrc) return bHasIsrc - aHasIsrc;

      const aDelta = durationDelta(source, a.candidate);
      const bDelta = durationDelta(source, b.candidate);

      if (aDelta !== bDelta) return aDelta - bDelta;

      const aQuality = youtubeQuality(a.candidate);
      const bQuality = youtubeQuality(b.candidate);

      if (aQuality !== bQuality) return bQuality - aQuality;

      const aPopularity = a.candidate.popularity ?? -1;
      const bPopularity = b.candidate.popularity ?? -1;

      if (aPopularity !== bPopularity) return bPopularity - aPopularity;

      return a.index - b.index;
    })
    .map(({ candidate, score: value }) => ({ candidate, score: value }));