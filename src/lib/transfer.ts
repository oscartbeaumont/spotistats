import { Option, Schema } from "effect";

import type { Capabilities, ServiceId } from "~/api";
import type { JobSnapshot, JobStatus } from "~/api/jobs";
import { TransferParams, TransferResult } from "~/api/transfers";
import { bucket, score } from "./matching";
import { serviceNames } from "./landing";
import { TrackRef } from "~/server/services/model";

/**
 * The transfer wizard and job page rules, kept out of the JSX.
 *
 * Everything here is a pure function of the API contract: which services may
 * read or write a category, what the selection adds up to, how a job's
 * snapshot maps onto the five phases, and which review rows still need a
 * decision. The pages render these answers; they never recompute them.
 */

/* ------------------------------------------------------------------ steps */

export const transferSteps = [
  {
    id: "from",
    label: "From",
    title: "Where are you moving from?",
    subtitle: "Pick the service your playlists are on now. Nothing changes until you start the transfer.",
  },
  {
    id: "what",
    label: "What",
    title: "What do you want to move?",
    subtitle: "Choose the playlists and saved music to move. You can change this until you start.",
  },
  {
    id: "to",
    label: "To",
    title: "Where are you moving to?",
    subtitle: "Only services that can receive playlists appear here.",
  },
  {
    id: "options",
    label: "Options",
    title: "Matching and playlist names",
    subtitle: "Choose how unsure matches are handled and how new playlists are named.",
  },
  {
    id: "start",
    label: "Start",
    title: "Start the transfer",
    subtitle: "We read your library, find each track on the target and add it. You can close this tab once it's running.",
  },
] as const;

export type TransferStepId = (typeof transferSteps)[number]["id"];

export const stepIndex = (id: TransferStepId): number =>
  transferSteps.findIndex((step) => step.id === id);

/* ------------------------------------------------------------ capabilities */

export type Category = "playlists" | "likedTracks" | "savedAlbums" | "followedArtists";

export const categories: readonly Category[] = [
  "playlists",
  "likedTracks",
  "savedAlbums",
  "followedArtists",
];

export const categoryLabels: Record<Category, string> = {
  playlists: "Playlists",
  likedTracks: "Liked songs",
  savedAlbums: "Saved albums",
  followedArtists: "Followed artists",
};

/** What a category's access level allows; "none" means the service has no such library. */
const readable = (access: string): boolean => access === "read" || access === "readwrite";
const writable = (access: string): boolean => access === "readwrite";

/** Whether this service can read a library at all, so it may be a transfer source. */
export const canReadLibrary = (capabilities: Capabilities): boolean =>
  readable(capabilities.library.playlists);

/** Whether this service can take a library, so it may be a transfer target. */
export const canWriteLibrary = (capabilities: Capabilities): boolean =>
  writable(capabilities.library.playlists) ||
  writable(capabilities.library.likedTracks) ||
  writable(capabilities.library.savedAlbums) ||
  writable(capabilities.library.followedArtists);

export interface Availability {
  readonly available: boolean;
  /** Why it is unavailable, in the page's words; null when it is available. */
  readonly reason: string | null;
}

const available: Availability = { available: true, reason: null };

const refused = (reason: string): Availability => ({ available: false, reason });

const accessOf = (capabilities: Capabilities, category: Category): string =>
  capabilities.library[category];

/**
 * Whether the source holds this category.
 *
 * An archive has no capabilities of its own: it carries exactly what a backup
 * wrote, so every category it lists is readable.
 */
export function sourceAvailability(
  service: ServiceId,
  capabilities: Capabilities | null,
  category: Category,
): Availability {
  if (capabilities === null) return available;

  return readable(accessOf(capabilities, category))
    ? available
    : refused(`${serviceNames[service]} has no ${categoryLabels[category].toLowerCase()} to read.`);
}

/**
 * Whether the target can take this category.
 *
 * The catalog lookups an album or artist needs are not in `Capabilities`; the
 * server checks those and answers 422, so this only covers the library side.
 */
export function targetAvailability(
  service: ServiceId,
  capabilities: Capabilities,
  category: Category,
): Availability {
  if (writable(accessOf(capabilities, category))) return available;

  return refused(
    accessOf(capabilities, category) === "none"
      ? `${serviceNames[service]} can't hold ${categoryLabels[category].toLowerCase()}.`
      : `${serviceNames[service]} can't write ${categoryLabels[category].toLowerCase()}.`,
  );
}

/** What a service can read, as the source card's one-line subtitle. */
export function librarySummary(capabilities: Capabilities): string {
  const parts = categories.flatMap((category) =>
    readable(accessOf(capabilities, category))
      ? [categoryLabels[category].toLowerCase()]
      : [],
  );

  return parts.length === 0 ? "Scrobbles only, no library" : parts.join(", ");
}

/**
 * The connections the account may use right now. A service still behind its
 * own flag keeps its identity but is not a transfer end: launching transfers
 * must not reveal an unlaunched service.
 */
export const enabledIdentities = <T extends { readonly service: ServiceId }>(
  identities: readonly T[],
  isEnabled: (service: ServiceId) => boolean,
): readonly T[] => identities.filter((identity) => isEnabled(identity.service));

/** The services a connected identity can transfer from, in the contract's order. */
export const transferSources = (
  services: readonly ServiceId[],
  capabilitiesOf: (service: ServiceId) => Capabilities,
): readonly ServiceId[] =>
  services.filter((service) => canReadLibrary(capabilitiesOf(service)));

/** The connected services that can take a transfer, never the source itself. */
export const transferTargets = (
  services: readonly ServiceId[],
  capabilitiesOf: (service: ServiceId) => Capabilities,
  source: ServiceId | null,
): readonly ServiceId[] =>
  services.filter(
    (service) => service !== source && canWriteLibrary(capabilitiesOf(service)),
  );

/* ---------------------------------------------------------------- the draft */

export type DraftSource =
  | { readonly kind: "service"; readonly service: ServiceId }
  | { readonly kind: "archive" };

export interface TransferDraft {
  readonly source: DraftSource | null;
  readonly target: ServiceId | null;
  /** "all" keeps every playlist, including one added after this screen. */
  readonly playlists: "all" | readonly string[];
  readonly likedTracks: boolean;
  readonly savedAlbums: boolean;
  readonly followedArtists: boolean;
  readonly autoAccept: boolean;
  readonly playlistPrefix: string;
}

export const initialDraft: TransferDraft = {
  source: null,
  target: null,
  playlists: "all",
  likedTracks: true,
  savedAlbums: true,
  followedArtists: true,
  autoAccept: true,
  playlistPrefix: "",
};

/** A source service for the parts of the draft that name one. */
export const draftService = (draft: TransferDraft): ServiceId | null =>
  draft.source?.kind === "service" ? draft.source.service : null;

/**
 * Picks a source and drops the categories that service cannot read.
 *
 * A category that cannot be read cannot be transferred, so leaving it ticked
 * would only fail the start with a 422 after the wizard had promised it. The
 * What screen shows the same rule when it disables a checkbox.
 */
export function chooseSource(
  draft: TransferDraft,
  source: DraftSource,
  capabilities: Capabilities | null,
): TransferDraft {
  const readable = (category: Category) =>
    capabilities === null ||
    sourceAvailability(
      source.kind === "service" ? source.service : "spotify",
      capabilities,
      category,
    ).available;

  return {
    ...draft,
    source,
    // A different library has different playlists, so a selection of ids from
    // the old source would name playlists this one may not have.
    playlists: sameSource(draft.source, source) ? draft.playlists : "all",
    // A target that is the same service can no longer be a target.
    target: source.kind === "service" && draft.target === source.service ? null : draft.target,
    likedTracks: draft.likedTracks && readable("likedTracks"),
    savedAlbums: draft.savedAlbums && readable("savedAlbums"),
    followedArtists: draft.followedArtists && readable("followedArtists"),
  };
}

/** Whether two draft sources name the same library. */
function sameSource(current: DraftSource | null, next: DraftSource): boolean {
  if (current === null || current.kind !== next.kind) return false;
  if (current.kind === "service" && next.kind === "service") {
    return current.service === next.service;
  }

  return true;
}

/** Picks a target and drops the categories it cannot take. */
export function chooseTarget(
  draft: TransferDraft,
  target: ServiceId,
  capabilities: Capabilities,
): TransferDraft {
  const takes = (category: Category) =>
    targetAvailability(target, capabilities, category).available;

  return {
    ...draft,
    target,
    likedTracks: draft.likedTracks && takes("likedTracks"),
    savedAlbums: draft.savedAlbums && takes("savedAlbums"),
    followedArtists: draft.followedArtists && takes("followedArtists"),
  };
}

/** The prefix the server will put in front of every playlist name. */
export function playlistName(prefix: string, name: string): string {
  const lead = prefix.trim();

  return lead === "" ? name : `${lead} ${name}`;
}

/* --------------------------------------------------------- what is selected */

/** The counts the wizard's rail shows, from the source list the API returned. */
export interface SelectionCounts {
  readonly playlistsSelected: number;
  readonly playlistsTotal: number;
  readonly playlistTracks: number;
  readonly likedTracks: number;
  readonly savedAlbums: number;
  readonly followedArtists: number;
  /** Playlist and liked-song tracks: the number the transfer will match. */
  readonly tracks: number;
}

export function selectionCounts(
  draft: TransferDraft,
  source: {
    readonly playlists: readonly PlaylistLike[];
    readonly counts: { readonly likedTracks: number; readonly savedAlbums: number; readonly followedArtists: number };
  } | null,
): SelectionCounts {
  const playlists = source?.playlists ?? [];
  const chosen = selectedPlaylists(draft, playlists);
  const playlistTracks = chosen.reduce((total, playlist) => total + (playlist.trackCount ?? 0), 0);
  const likedTracks = draft.likedTracks ? (source?.counts.likedTracks ?? 0) : 0;

  return {
    playlistsSelected: chosen.length,
    playlistsTotal: playlists.length,
    playlistTracks,
    likedTracks,
    savedAlbums: draft.savedAlbums ? (source?.counts.savedAlbums ?? 0) : 0,
    followedArtists: draft.followedArtists ? (source?.counts.followedArtists ?? 0) : 0,
    tracks: playlistTracks + likedTracks,
  };
}

interface PlaylistLike {
  readonly id: string;
  readonly name: string;
  readonly trackCount?: number | null;
}

/** The playlists the draft takes: all of them, or the ids it names. */
export function selectedPlaylists<A extends PlaylistLike>(
  draft: TransferDraft,
  playlists: readonly A[],
): readonly A[] {
  if (draft.playlists === "all") return playlists;

  const chosen = new Set(draft.playlists);

  return playlists.filter((playlist) => chosen.has(playlist.id));
}

/**
 * Ticks or unticks one playlist.
 *
 * "all" is a promise about future playlists, not a list of ids, so unticking
 * one has to expand it first: otherwise removing that id from an empty set
 * would clear every playlist instead of the one that was unticked.
 */
export function togglePlaylist(
  draft: TransferDraft,
  playlists: readonly PlaylistLike[],
  id: string,
  on: boolean,
): TransferDraft {
  const current =
    draft.playlists === "all"
      ? playlists.map((playlist) => playlist.id)
      : draft.playlists;
  const next = new Set(current);

  if (on) next.add(id);
  else next.delete(id);

  return { ...draft, playlists: [...next] };
}

/** Selects or clears every playlist at once. */
export function setAllPlaylists(draft: TransferDraft, playlists: readonly PlaylistLike[], on: boolean): TransferDraft {
  if (on) return { ...draft, playlists: "all" };

  // An empty list is a real answer ("no playlists"), not "everything": the
  // API keeps those apart, so clearing every box writes an empty selection.
  return { ...draft, playlists: playlists.length === 0 ? "all" : [] };
}

/* ------------------------------------------------------------ start checks */

export interface DraftProblem {
  readonly message: string;
  /** The step the person has to go back to. */
  readonly step: TransferStepId;
}

/**
 * What still stops the transfer from starting, or null when it may.
 *
 * The server re-checks all of this; here it keeps the button honest and names
 * the step that needs attention instead of failing after the press.
 */
export function draftProblem(
  draft: TransferDraft,
  sourceCapabilities: Capabilities | null,
  targetCapabilities: Capabilities | null,
): DraftProblem | null {
  if (draft.source === null) {
    return { message: "Choose where the library is coming from.", step: "from" };
  }

  if (draft.target === null) {
    return { message: "Choose where the library is going.", step: "to" };
  }

  const source = draftService(draft);

  if (source !== null && source === draft.target) {
    return { message: "Choose a different service to transfer into.", step: "to" };
  }

  const selected = [
    draft.playlists === "all" || draft.playlists.length > 0,
    draft.likedTracks,
    draft.savedAlbums,
    draft.followedArtists,
  ] as const;

  if (!selected.some(Boolean)) {
    return { message: "Choose at least one thing to move.", step: "what" };
  }

  for (const category of categories) {
    const wanted =
      category === "playlists"
        ? draft.playlists === "all" || draft.playlists.length > 0
        : draft[category];

    if (!wanted) continue;

    if (source !== null) {
      const from = sourceAvailability(source, sourceCapabilities, category);

      if (!from.available) return { message: from.reason ?? "", step: "what" };
    }

    if (targetCapabilities !== null) {
      const to = targetAvailability(draft.target, targetCapabilities, category);

      if (!to.available) return { message: to.reason ?? "", step: "what" };
    }
  }

  return null;
}

/** The request body for `POST /api/transfers`, or null while the draft is incomplete. */
export function transferParams(
  draft: TransferDraft,
  archiveUploadId: string | null,
): TransferParams | null {
  if (draft.source === null || draft.target === null) return null;

  const source =
    draft.source.kind === "service"
      ? ({ type: "service", service: draft.source.service } as const)
      : archiveUploadId === null
        ? null
        : ({ type: "archive", uploadId: archiveUploadId } as const);

  if (source === null) return null;

  const prefix = draft.playlistPrefix.trim();
  const params: TransferParams = {
    source,
    target: draft.target,
    items: {
      playlists: draft.playlists === "all" ? "all" : [...draft.playlists],
      likedTracks: draft.likedTracks,
      savedAlbums: draft.savedAlbums,
      followedArtists: draft.followedArtists,
    },
    autoAccept: draft.autoAccept,
  };

  return prefix === "" ? params : { ...params, playlistPrefix: prefix };
}

/**
 * How long the matching step should take.
 *
 * Matching runs about 13 tracks a second against the target's catalog, so a
 * 3,000-track library is roughly four minutes. The wizard says "about" for a
 * reason: a rate limit or a quota wait moves it.
 */
export function estimateMinutes(tracks: number): number {
  return Math.max(1, Math.ceil(tracks / 800));
}

/* ---------------------------------------------------------------- the phases */

export const phaseNames = ["Reading", "Matching", "Review", "Writing", "Done"] as const;

export type PhaseState = "done" | "active" | "pending" | "stopped";

export interface TransferPhase {
  readonly name: (typeof phaseNames)[number];
  readonly state: PhaseState;
  readonly detail: string | null;
}

/** The phase a snapshot is in, as an index into `phaseNames`. */
export function phaseIndex(snapshot: JobSnapshot): number {
  if (snapshot.status === "succeeded") return 4;
  if (snapshot.status === "needs_review") return 2;

  switch (snapshot.phase) {
    case "reading":
      return 0;
    case "matching":
      return 1;
    case "writing":
      return 3;
    default:
      return snapshot.status === "queued" ? 0 : 1;
  }
}

/**
 * The stepper: where each phase stands, and the detail line beside it.
 *
 * A failed or cancelled job keeps the phase it reached marked as stopped, so
 * the page can say how far it got rather than pretending it never started.
 */
export function transferPhases(snapshot: JobSnapshot): readonly TransferPhase[] {
  const current = phaseIndex(snapshot);
  const stopped = snapshot.status === "failed" || snapshot.status === "cancelled";
  const done = snapshot.status === "succeeded";

  return phaseNames.map((name, index) => {
    const state: PhaseState =
      done || index < current
        ? "done"
        : index === current
          ? stopped
            ? "stopped"
            : "active"
          : "pending";

    return { name, state, detail: phaseDetail(snapshot, name, index, current) };
  });
}

const tracks = (count: number): string => `${count.toLocaleString("en-GB")} tracks`;

function phaseDetail(
  snapshot: JobSnapshot,
  name: (typeof phaseNames)[number],
  index: number,
  current: number,
): string | null {
  if (index > current) return null;

  const pausedHere = snapshot.status === "waiting_quota" && index === current;
  const stoppedHere =
    (snapshot.status === "failed" || snapshot.status === "cancelled") &&
    index === current;
  const passed = index < current;

  switch (name) {
    case "Reading": {
      const total = snapshot.progress?.total;

      if (stoppedHere) return "Stopped";
      if (!passed) return null;

      return total === undefined ? "Done" : `Done, ${tracks(total)}`;
    }
    case "Matching": {
      if (pausedHere) return "Paused at the daily limit";
      if (stoppedHere) return "Stopped";

      const percent = progressPercent(snapshot);
      const detail = percent === null ? null : `${percent}%`;

      if (passed) return detail === null ? "Done" : `Done, ${detail}`;

      return detail === null ? null : `In progress, ${detail}`;
    }
    case "Review": {
      const counts = snapshot.needsReview;

      // Auto-accept skips the review entirely, so a finished matching step
      // with no counts means there was nothing to ask about.
      if (counts === null) return passed ? "Nothing to review" : null;

      const left = counts.review + counts.missing;

      return left === 0 ? "Nothing to review" : `${left.toLocaleString("en-GB")} to review`;
    }
    case "Writing":
      if (pausedHere) return "Paused at the daily limit";
      if (stoppedHere) return "Stopped";

      return passed ? "Done" : "In progress";
    case "Done":
      return snapshot.status === "succeeded" ? "Finished" : "Not started";
  }
}

/** `done / total` as a whole percent, or null before the first progress event. */
export function progressPercent(snapshot: JobSnapshot): number | null {
  const progress = snapshot.progress;

  if (progress === null || progress.total <= 0) return null;

  return Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)));
}

/** The three counters the progress card shows; null means "not counted yet". */
export interface TransferCounts {
  readonly matched: number | null;
  readonly review: number | null;
  readonly missing: number | null;
}

export function transferCounts(snapshot: JobSnapshot): TransferCounts {
  const counts = snapshot.needsReview;

  return {
    matched: snapshot.progress?.done ?? null,
    review: counts?.review ?? null,
    missing: counts?.missing ?? null,
  };
}

/* ------------------------------------------------------------------- labels */

export const jobStatusLabels: Record<JobStatus, string> = {
  queued: "Queued",
  running: "Running",
  needs_review: "Needs review",
  writing: "Writing",
  waiting_quota: "Paused",
  succeeded: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** The page's title: "Spotify → YouTube Music", or a restore from a file. */
export function transferTitle(params: TransferParams | null): string {
  if (params === null) return "Transfer";

  const target = serviceNames[params.target];

  return params.source.type === "service"
    ? `${serviceNames[params.source.service]} → ${target}`
    : `Backup file → ${target}`;
}

/** A short, readable handle for a ULID job id. */
export const shortJobId = (id: string): string => `#${id.slice(-4).toUpperCase()}`;

/** "9:00am", in the reader's timezone. */
export function localTimeLabel(ms: number, timeZone?: string): string {
  return (
    new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone,
    })
      .format(new Date(ms))
      // The design writes "9:00am": no space, lower case, beside a day.
      .replace(" ", "")
      .replace("AM", "am")
      .replace("PM", "pm")
  );
}

/** "Tue 9 Dec", in the reader's timezone. */
export function dayLabel(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(new Date(ms));
}

/** The quota line: "9:00am, Tue 9 Dec". */
export const resumeLabel = (ms: number, timeZone?: string): string =>
  `${localTimeLabel(ms, timeZone)}, ${dayLabel(ms, timeZone)}`;

/** "just now", "4 minutes ago": how long a job has been going. */
export function relativeLabel(ms: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000));

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;

  const hours = Math.round(minutes / 60);

  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;

  const days = Math.round(hours / 24);

  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** "in about 11 hours", for a quota wait's remaining time. */
export function timeUntilLabel(ms: number, now = Date.now()): string {
  const minutes = Math.ceil((ms - now) / 60_000);

  if (minutes <= 0) return "any moment";
  if (minutes < 60) return `in about ${minutes} minute${minutes === 1 ? "" : "s"}`;

  const hours = Math.round(minutes / 60);

  return `in about ${hours} hour${hours === 1 ? "" : "s"}`;
}

/** The job's one-line headline: "Placed 412 of 664 tracks". */
export function progressHeadline(snapshot: JobSnapshot): string {
  const progress = snapshot.progress;

  if (progress === null) return "Getting started";

  const verb = phaseIndex(snapshot) >= 3 ? "Placed" : "Matched";

  return `${verb} ${progress.done.toLocaleString("en-GB")} of ${progress.total.toLocaleString("en-GB")} tracks`;
}

/** The sentence under the headline, which says what the job is doing now. */
export function progressDetail(snapshot: JobSnapshot, target: ServiceId | null): string {
  const name = target === null ? "the target" : serviceNames[target];
  const progress = snapshot.progress;
  const left = progress === null ? 0 : Math.max(0, progress.total - progress.done);

  if (snapshot.status === "waiting_quota") {
    return `Paused at ${name}'s daily limit. The remaining ${left.toLocaleString("en-GB")} tracks continue automatically when it resets.`;
  }

  if (snapshot.status === "queued") return "Queued. It starts shortly.";

  switch (snapshot.phase) {
    case "reading":
      return `Reading your library from the source.`;
    case "matching":
      return `Finding each track on ${name}.`;
    case "writing":
      return `Adding tracks to ${name} in their original order.`;
    default:
      return progress?.label ?? `Working through your library.`;
  }
}

/** "all 4 playlists", "2 of 4 playlists", or "no playlists" for the rail. */
export function playlistSelectionLabel(draft: TransferDraft, total: number): string {
  if (total === 0) return "No playlists";

  if (draft.playlists === "all") return `All ${total} playlists`;

  const count = draft.playlists.length;

  return count === 0 ? "No playlists" : `${count} of ${total} playlists`;
}

/* ------------------------------------------------------------------- review */

/** One row a person can decide. */
export interface ReviewRow {
  readonly itemKey: string;
  readonly status: string;
  readonly source: TrackRef | null;
  /** The track the engine would take; null when nothing came close. */
  readonly chosen: TrackRef | null;
  readonly candidates: readonly TrackRef[];
  readonly id: number;
}

const decodeTrack = Schema.decodeUnknownOption(TrackRef);
const decodeResult = Schema.decodeUnknownOption(TransferResult);
const decodeParams = Schema.decodeUnknownOption(TransferParams);

/** A finished job's result, or null when it has none (or it cannot be read). */
export const decodeTransferResult = (value: unknown): TransferResult | null =>
  Option.getOrNull(decodeResult(value));

/** A job's stored params; null when the row does not hold a transfer. */
export const decodeTransferParams = (value: unknown): TransferParams | null =>
  Option.getOrNull(decodeParams(value));

export function decodeTrackRef(value: unknown): TrackRef | null {
  return Option.getOrNull(decodeTrack(value));
}

/**
 * A stored job item as the review list needs it.
 *
 * `source` wraps the track with the item's own key, so a row survives a retry
 * that reuses it; a row whose JSON cannot be decoded is dropped rather than
 * rendered half-empty.
 */
export function reviewRow(item: {
  readonly id: number;
  readonly itemKey: string;
  readonly status: string;
  readonly source: unknown;
  readonly chosen: unknown;
  readonly candidates: readonly unknown[];
}): ReviewRow | null {
  const sourceTrack =
    typeof item.source === "object" && item.source !== null
      ? decodeTrackRef((item.source as { readonly track?: unknown }).track)
      : null;

  if (sourceTrack === null) return null;

  return {
    id: item.id,
    itemKey: item.itemKey,
    status: item.status,
    source: sourceTrack,
    chosen: decodeTrackRef(item.chosen),
    candidates: item.candidates.flatMap((candidate) => {
      const track = decodeTrackRef(candidate);

      return track === null ? [] : [track];
    }),
  };
}

/** The confidence the engine's own scoring gives a row's candidate, 0 to 100. */
export function confidencePercent(source: TrackRef, candidate: TrackRef): number {
  return Math.round(score(source, candidate) * 100);
}

/** The chip's tone for a confidence: green for confident, coral below it. */
export function confidenceTone(percent: number): "up" | "down" | "flat" {
  const band = bucket(percent / 100);

  return band === "confident" ? "up" : band === "review" ? "down" : "flat";
}

/** What a person decided about one row. */
export type Decision =
  | { readonly kind: "accept"; readonly id: string }
  | { readonly kind: "skip" }
  | { readonly kind: "manual"; readonly track: TrackRef };

/** A decision per row, keyed by the row's item key. */
export type DecisionMap = ReadonlyMap<string, Decision>;

export interface ReviewProgress {
  readonly decided: number;
  readonly remaining: number;
}

export function reviewProgress(rows: readonly ReviewRow[], decisions: DecisionMap): ReviewProgress {
  const decided = rows.filter((row) => decisions.has(row.itemKey)).length;

  return { decided, remaining: rows.length - decided };
}

/**
 * Accepts every suggestion that has one.
 *
 * A row with no candidate cannot be accepted; it stays for the person, which
 * is why the button counts only the rows it will actually resolve.
 */
export function acceptAllSuggestions(rows: readonly ReviewRow[], decisions: DecisionMap): DecisionMap {
  const next = new Map(decisions);

  for (const row of rows) {
    if (row.chosen === null || decisions.has(row.itemKey)) continue;

    next.set(row.itemKey, { kind: "accept", id: row.chosen.id });
  }

  return next;
}

/** Skips every row the engine found nothing for. */
export function skipAllMissing(rows: readonly ReviewRow[], decisions: DecisionMap): DecisionMap {
  const next = new Map(decisions);

  for (const row of rows) {
    if (row.status !== "missing" || decisions.has(row.itemKey)) continue;

    next.set(row.itemKey, { kind: "skip" });
  }

  return next;
}

/** The rows an "accept all" would resolve, for the button's count. */
export const acceptableCount = (rows: readonly ReviewRow[]): number =>
  rows.filter((row) => row.chosen !== null).length;

/** The rows a "skip all not found" would resolve. */
export const missingCount = (rows: readonly ReviewRow[]): number =>
  rows.filter((row) => row.status === "missing").length;

/** The request body `POST /api/jobs/:id/review` takes. */
export function reviewSubmission(rows: readonly ReviewRow[], decisions: DecisionMap) {
  const missing = rows.filter((row) => !decisions.has(row.itemKey));

  if (missing.length > 0) return null;

  return {
    decisions: rows.map((row) => {
      const decision = decisions.get(row.itemKey);

      if (decision === undefined || decision.kind === "skip") {
        return { itemKey: row.itemKey, decision: { skip: true as const } };
      }

      if (decision.kind === "manual") {
        return { itemKey: row.itemKey, decision: { manual: decision.track } };
      }

      return { itemKey: row.itemKey, decision: { choose: decision.id } };
    }),
  };
}
