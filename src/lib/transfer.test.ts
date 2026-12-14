import { describe, expect, it } from "vitest";

import type { Capabilities, ServiceId } from "~/api";
import type { JobSnapshot } from "~/api/jobs";
import type { PlaylistRef } from "~/server/services/model";

import {
  acceptAllSuggestions,
  acceptableCount,
  canReadLibrary,
  canWriteLibrary,
  categoryLabels,
  chooseSource,
  chooseTarget,
  confidencePercent,
  confidenceTone,
  decodeTransferParams,
  decodeTransferResult,
  draftProblem,
  draftService,
  enabledIdentities,
  estimateMinutes,
  initialDraft,
  librarySummary,
  localTimeLabel,
  missingCount,
  phaseIndex,
  playlistName,
  playlistSelectionLabel,
  progressDetail,
  progressHeadline,
  progressPercent,
  relativeLabel,
  resumeLabel,
  reviewProgress,
  reviewRow,
  reviewSubmission,
  selectionCounts,
  type Decision,
  setAllPlaylists,
  shortJobId,
  skipAllMissing,
  sourceAvailability,
  stepIndex,
  targetAvailability,
  timeUntilLabel,
  togglePlaylist,
  transferCounts,
  transferParams,
  transferPhases,
  transferSources,
  transferSteps,
  transferTargets,
  transferTitle,
  type TransferDraft,
} from "./transfer";

const capabilities = (
  library: Partial<Capabilities["library"]> = {},
  overrides: Partial<Capabilities> = {},
): Capabilities => ({
  signIn: true,
  history: { api: "exact", backfill: false, fileImport: true },
  nowPlaying: false,
  topLists: "none",
  library: {
    playlists: "readwrite",
    likedTracks: "readwrite",
    savedAlbums: "readwrite",
    followedArtists: "readwrite",
    ...library,
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
  ...overrides,
});

const spotify = capabilities();
const youtube = capabilities({
  savedAlbums: "none",
  followedArtists: "readwrite",
});
const lastfm = capabilities({
  playlists: "none",
  likedTracks: "read",
  savedAlbums: "none",
  followedArtists: "none",
});

const libraryTable = (service: ServiceId): Capabilities =>
  service === "lastfm" ? lastfm : spotify;

const playlists: readonly PlaylistRef[] = [
  { service: "spotify", id: "a", name: "Late night drive", ownedByUser: true, trackCount: 48 },
  { service: "spotify", id: "b", name: "Kitchen radio", ownedByUser: true, trackCount: 32 },
  { service: "spotify", id: "c", name: "Slow Season", ownedByUser: true, trackCount: 61 },
];

const source = {
  playlists,
  counts: { likedTracks: 1240, savedAlbums: 38, followedArtists: 96 },
};

const snapshot = (value: Partial<JobSnapshot>): JobSnapshot => ({
  status: "running",
  phase: null,
  progress: null,
  needsReview: null,
  quotaWait: null,
  done: null,
  failed: null,
  updatedAt: 0,
  ...value,
});

const draft = (value: Partial<TransferDraft> = {}): TransferDraft => ({
  ...initialDraft,
  source: { kind: "service", service: "spotify" },
  target: "youtube-music",
  ...value,
});

describe("transfer steps", () => {
  it("lists the five steps in the order the wizard walks them", () => {
    expect(transferSteps.map((step) => step.label)).toEqual([
      "From",
      "What",
      "To",
      "Options",
      "Start",
    ]);
    expect(stepIndex("from")).toBe(0);
    expect(stepIndex("options")).toBe(3);
    expect(stepIndex("start")).toBe(4);
  });
});

describe("capabilities", () => {
  it("treats a library as readable when it can be read or written", () => {
    expect(canReadLibrary(spotify)).toBe(true);
    expect(canReadLibrary(lastfm)).toBe(false);
    expect(canWriteLibrary(spotify)).toBe(true);
    expect(
      canWriteLibrary(
        capabilities({
          playlists: "read",
          likedTracks: "read",
          savedAlbums: "read",
          followedArtists: "read",
        }),
      ),
    ).toBe(false);
    // One writable category is enough to be a target: the wizard then offers
    // only that category and disables the rest.
    expect(canWriteLibrary(capabilities({ playlists: "read" }))).toBe(true);
    expect(
      canWriteLibrary(capabilities({ playlists: "none", likedTracks: "readwrite" })),
    ).toBe(true);
  });

  it("names the service in a refusal instead of saying 'unsupported'", () => {
    const playlistsOfLastfm = sourceAvailability("lastfm", lastfm, "playlists");

    expect(playlistsOfLastfm.available).toBe(false);
    expect(playlistsOfLastfm.reason).toBe("Last.fm has no playlists to read.");

    expect(targetAvailability("youtube-music", youtube, "savedAlbums").reason).toBe(
      "YouTube Music can't hold saved albums.",
    );
    expect(
      targetAvailability("spotify", capabilities({ playlists: "read" }), "playlists")
        .reason,
    ).toBe("Spotify can't write playlists.");
  });

  it("lets an archive answer for every category, because it has no capabilities", () => {
    for (const category of Object.keys(categoryLabels) as (keyof typeof categoryLabels)[]) {
      expect(sourceAvailability("spotify", null, category).available).toBe(true);
    }
  });

  it("summarises what a service can read for its card", () => {
    expect(librarySummary(spotify)).toBe(
      "playlists, liked songs, saved albums, followed artists",
    );
    expect(librarySummary(lastfm)).toBe("liked songs");
    expect(librarySummary(capabilities({ likedTracks: "none" }))).toBe(
      "playlists, saved albums, followed artists",
    );
  });

  it("drops a connected service that is still behind its own flag", () => {
    const identities = [
      { service: "spotify" },
      { service: "lastfm" },
      { service: "soundcloud" },
    ] as const;

    expect(
      enabledIdentities(identities, (service) => service !== "soundcloud"),
    ).toEqual([{ service: "spotify" }, { service: "lastfm" }]);
  });

  it("filters connected services into sources and targets", () => {
    expect(
      transferSources(["spotify", "lastfm", "apple-music"], libraryTable),
    ).toEqual(["spotify", "apple-music"]);

    expect(
      transferTargets(["spotify", "youtube-music", "lastfm"], libraryTable, "spotify"),
    ).toEqual(["youtube-music"]);
  });
});

describe("the draft", () => {
  it("starts with everything selected and auto-accept on", () => {
    expect(initialDraft.playlists).toBe("all");
    expect(initialDraft.autoAccept).toBe(true);
    expect(initialDraft.target).toBeNull();
    expect(draftService(initialDraft)).toBeNull();
  });

  it("counts the selection from the source the API returned", () => {
    const counts = selectionCounts(draft(), source);

    expect(counts).toMatchObject({
      playlistsSelected: 3,
      playlistsTotal: 3,
      playlistTracks: 141,
      likedTracks: 1240,
      savedAlbums: 38,
      followedArtists: 96,
      tracks: 1381,
    });
  });

  it("counts only the playlists that are ticked", () => {
    const counts = selectionCounts(
      draft({ playlists: ["a", "c"], likedTracks: false }),
      source,
    );

    expect(counts.playlistsSelected).toBe(2);
    expect(counts.playlistTracks).toBe(109);
    expect(counts.likedTracks).toBe(0);
    expect(counts.tracks).toBe(109);
  });

  it("ticks and unticks a playlist, keeping an empty answer distinct from all", () => {
    const one = togglePlaylist(draft({ playlists: [] }), playlists, "a", true);

    expect(one.playlists).toEqual(["a"]);

    const none = togglePlaylist(one, playlists, "a", false);

    expect(none.playlists).toEqual([]);
    expect(setAllPlaylists(none, playlists, true).playlists).toBe("all");
    expect(setAllPlaylists(draft(), playlists, false).playlists).toEqual([]);
  });

  it("unticks one playlist from all without clearing the rest", () => {
    const withoutB = togglePlaylist(draft(), playlists, "b", false);

    expect(withoutB.playlists).toEqual(["a", "c"]);

    // Ticking it back keeps the explicit list: the source may grow later, so
    // "all" is only restored by the Select all action.
    expect(togglePlaylist(withoutB, playlists, "b", true).playlists).toEqual([
      "a",
      "c",
      "b",
    ]);
  });

  it("resets the playlist selection when the source changes", () => {
    const chosen = draft({ playlists: ["a"] });

    expect(
      chooseSource(chosen, { kind: "service", service: "spotify" }, spotify)
        .playlists,
    ).toEqual(["a"]);

    expect(
      chooseSource(chosen, { kind: "service", service: "lastfm" }, lastfm)
        .playlists,
    ).toBe("all");

    expect(
      chooseSource(chosen, { kind: "archive" }, null).playlists,
    ).toBe("all");
  });

  it("drops the categories a new target cannot take", () => {
    const chosen = chooseTarget(draft(), "youtube-music", youtube);

    expect(chosen.target).toBe("youtube-music");
    expect(chosen.savedAlbums).toBe(false);
    expect(chosen.followedArtists).toBe(true);
    expect(chosen.likedTracks).toBe(true);
  });

  it("drops the categories a new source cannot read, and a target that is itself", () => {
    const chosen = chooseSource(
      { ...initialDraft, target: "lastfm" },
      { kind: "service", service: "lastfm" },
      lastfm,
    );

    expect(chosen.source).toEqual({ kind: "service", service: "lastfm" });
    expect(chosen.likedTracks).toBe(true);
    expect(chosen.savedAlbums).toBe(false);
    expect(chosen.followedArtists).toBe(false);
    expect(chosen.target).toBeNull();

    const archive = chooseSource(initialDraft, { kind: "archive" }, null);

    expect(archive.likedTracks).toBe(true);
    expect(archive.savedAlbums).toBe(true);
  });

  it("labels the selection for the rail", () => {
    expect(playlistSelectionLabel(draft(), 14)).toBe("All 14 playlists");
    expect(playlistSelectionLabel(draft({ playlists: ["a"] }), 14)).toBe(
      "1 of 14 playlists",
    );
    expect(playlistSelectionLabel(draft({ playlists: [] }), 14)).toBe("No playlists");
    expect(playlistSelectionLabel(draft(), 0)).toBe("No playlists");
  });

  it("applies the prefix without leaving a double space", () => {
    expect(playlistName("Moved from Spotify — ", "Late night drive")).toBe(
      "Moved from Spotify — Late night drive",
    );
    expect(playlistName("  ", "Late night drive")).toBe("Late night drive");
  });
});

describe("asking what is missing", () => {
  it("names the step that has to change", () => {
    expect(draftProblem(initialDraft, null, youtube)?.step).toBe("from");
    expect(draftProblem(draft({ target: null }), spotify, null)?.step).toBe("to");
    expect(draftProblem(draft({ target: "spotify" }), spotify, spotify)?.step).toBe("to");
    expect(
      draftProblem(
        draft({ likedTracks: false, savedAlbums: false, followedArtists: false, playlists: [] }),
        spotify,
        youtube,
      )?.step,
    ).toBe("what");
  });

  it("stops a category the target cannot hold", () => {
    const problem = draftProblem(draft(), spotify, youtube);

    expect(problem).toEqual({
      message: "YouTube Music can't hold saved albums.",
      step: "what",
    });

    const withoutAlbums = draftProblem(draft({ savedAlbums: false }), spotify, youtube);

    expect(withoutAlbums).toBeNull();
  });
});

describe("the request body", () => {
  it("sends a service source with the trimmed prefix", () => {
    expect(transferParams(draft({ playlistPrefix: "  Moved  " }), null)).toEqual({
      source: { type: "service", service: "spotify" },
      target: "youtube-music",
      items: {
        playlists: "all",
        likedTracks: true,
        savedAlbums: true,
        followedArtists: true,
      },
      autoAccept: true,
      playlistPrefix: "Moved",
    });
  });

  it("sends an archive source only once the upload answered", () => {
    const archive = draft({ source: { kind: "archive" } });

    expect(transferParams(archive, null)).toBeNull();
    expect(transferParams(archive, "abc123")?.source).toEqual({
      type: "archive",
      uploadId: "abc123",
    });
  });

  it("sends an explicit playlist list when only some are ticked", () => {
    expect(
      transferParams(draft({ playlists: ["a", "b"] }), null)?.items.playlists,
    ).toEqual(["a", "b"]);
  });

  it("estimates the matching time from the track count", () => {
    expect(estimateMinutes(0)).toBe(1);
    expect(estimateMinutes(800)).toBe(1);
    expect(estimateMinutes(3182)).toBe(4);
  });
});

describe("the phases", () => {
  it("walks reading, matching, review writing and done", () => {
    const reading = transferPhases(snapshot({ status: "queued" }));

    expect(reading.map((phase) => phase.state)).toEqual([
      "active",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);

    const matching = transferPhases(
      snapshot({
        phase: "matching",
        progress: { done: 412, total: 664 },
      }),
    );

    expect(phaseIndex(snapshot({ phase: "matching" }))).toBe(1);
    expect(matching.map((phase) => phase.state)).toEqual([
      "done",
      "active",
      "pending",
      "pending",
      "pending",
    ]);
    expect(matching[0]?.detail).toBe("Done, 664 tracks");
    expect(matching[1]?.detail).toBe("In progress, 62%");

    const review = transferPhases(
      snapshot({ status: "needs_review", needsReview: { review: 58, missing: 24 } }),
    );

    expect(review.map((phase) => phase.state)).toEqual([
      "done",
      "done",
      "active",
      "pending",
      "pending",
    ]);
    expect(review[2]?.detail).toBe("82 to review");

    const writing = transferPhases(snapshot({ status: "writing", phase: "writing" }));

    expect(writing.map((phase) => phase.state)).toEqual([
      "done",
      "done",
      "done",
      "active",
      "pending",
    ]);

    const finished = transferPhases(snapshot({ status: "succeeded" }));

    expect(finished.every((phase) => phase.state === "done")).toBe(true);
  });

  it("keeps a paused job on writing", () => {
    const paused = transferPhases(
      snapshot({
        status: "waiting_quota",
        phase: "writing",
        quotaWait: { resumesAtMs: 1_800_000_000_000 },
      }),
    );

    expect(paused[3]?.state).toBe("active");
    expect(paused[3]?.detail).toBe("Paused at the daily limit");
  });

  it("marks the phase a failed job reached as stopped, not done", () => {
    const failed = transferPhases(
      snapshot({ status: "failed", phase: "writing", progress: { done: 412, total: 664 } }),
    );

    expect(failed[3]?.state).toBe("stopped");
    expect(failed[3]?.detail).toBe("Stopped");
    expect(failed[4]?.state).toBe("pending");
  });

  it("rounds the bar and refuses to divide by zero", () => {
    expect(progressPercent(snapshot({}))).toBeNull();
    expect(progressPercent(snapshot({ progress: { done: 0, total: 0 } }))).toBeNull();
    expect(progressPercent(snapshot({ progress: { done: 412, total: 664 } }))).toBe(62);
  });

  it("counts matches from progress and reviews from the review counts", () => {
    expect(
      transferCounts(
        snapshot({
          progress: { done: 412, total: 664 },
          needsReview: { review: 58, missing: 24 },
        }),
      ),
    ).toEqual({ matched: 412, review: 58, missing: 24 });

    expect(transferCounts(snapshot({ status: "queued" }))).toEqual({
      matched: null,
      review: null,
      missing: null,
    });
  });
});

describe("labels", () => {
  it("titles the job by both ends", () => {
    expect(transferTitle(transferParams(draft(), null))).toBe("Spotify → YouTube Music");
    expect(
      transferTitle(transferParams(draft({ source: { kind: "archive" } }), "upload")),
    ).toBe("Backup file → YouTube Music");
    expect(transferTitle(null)).toBe("Transfer");
  });

  it("shortens a job id to its last four characters", () => {
    expect(shortJobId("01JQZ7M4Y3W9K5C2N8B6V4X1RA")).toBe("#X1RA");
  });

  it("says how long ago a job started and when a quota resets", () => {
    const now = 1_800_000_000_000;

    expect(relativeLabel(now - 20_000, now)).toBe("just now");
    expect(relativeLabel(now - 60_000, now)).toBe("1 minute ago");
    expect(relativeLabel(now - 4 * 60_000, now)).toBe("4 minutes ago");
    expect(relativeLabel(now - 3 * 3_600_000, now)).toBe("3 hours ago");
    expect(relativeLabel(now - 50 * 3_600_000, now)).toBe("2 days ago");

    expect(timeUntilLabel(now + 11 * 3_600_000, now)).toBe("in about 11 hours");
    expect(timeUntilLabel(now + 25 * 60_000, now)).toBe("in about 25 minutes");
    expect(timeUntilLabel(now - 1, now)).toBe("any moment");
  });

  it("headlines the progress with what the job is doing", () => {
    expect(
      progressHeadline(snapshot({ phase: "matching", progress: { done: 412, total: 664 } })),
    ).toBe("Matched 412 of 664 tracks");
    expect(
      progressHeadline(snapshot({ status: "writing", phase: "writing", progress: { done: 412, total: 664 } })),
    ).toBe("Placed 412 of 664 tracks");
    expect(progressHeadline(snapshot({}))).toBe("Getting started");

    expect(
      progressDetail(
        snapshot({
          status: "waiting_quota",
          phase: "writing",
          progress: { done: 412, total: 664 },
        }),
        "youtube-music",
      ),
    ).toBe("Paused at YouTube Music's daily limit. The remaining 252 tracks continue automatically when it resets.");
    expect(
      progressDetail(snapshot({ phase: "matching" }), "youtube-music"),
    ).toBe("Finding each track on YouTube Music.");
  });

  it("decodes a stored result and params, refusing anything else", () => {
    const result = {
      items: [],
      added: 604,
      skipped: 36,
      failed: 24,
      reportUrl: "/api/jobs/abc/report",
    };

    expect(decodeTransferResult(result)?.added).toBe(604);
    expect(decodeTransferResult({ added: "lots" })).toBeNull();
    expect(decodeTransferParams({ target: "spotify" })).toBeNull();
    expect(
      decodeTransferParams({
        source: { type: "service", service: "spotify" },
        target: "youtube-music",
        items: { playlists: "all", likedTracks: true, savedAlbums: false, followedArtists: false },
        autoAccept: true,
      })?.target,
    ).toBe("youtube-music");
  });

  it("names the resume time in the reader's timezone", () => {
    // 2026-12-09T09:00:00Z
    const resumesAt = Date.UTC(2026, 11, 9, 9, 0, 0);

    expect(localTimeLabel(resumesAt, "UTC")).toBe("9:00am");
    expect(resumeLabel(resumesAt, "UTC")).toBe("9:00am, Wed 9 Dec");
  });
});

describe("review rows", () => {
  const sourceTrack = {
    service: "spotify" as const,
    id: "track-1",
    title: "Night Bus Home",
    artists: ["Northbound"],
    album: "Northbound",
    durationMs: 280_000,
  };

  const candidate = {
    service: "youtube-music" as const,
    id: "yt-1",
    title: "Night Bus Home (Live)",
    artists: ["Northbound"],
    album: "live album",
    durationMs: 280_000,
  };

  interface StoredItem {
    id: number;
    itemKey: string;
    status: string;
    source: unknown;
    chosen: unknown;
    candidates: readonly unknown[];
  }

  const row = (value: Partial<StoredItem>): StoredItem => ({
    id: 1,
    itemKey: "playlist:a#0",
    status: "review",
    source: { itemKey: "playlist:a", kind: "playlist", track: sourceTrack, addedAt: null },
    chosen: candidate,
    candidates: [candidate, { ...candidate, id: "yt-2", title: "Night Bus Home" }],
    ...value,
  });

  it("decodes a stored row into the source track and its candidates", () => {
    const decoded = reviewRow(row({}));

    expect(decoded?.source?.title).toBe("Night Bus Home");
    expect(decoded?.chosen?.id).toBe("yt-1");
    expect(decoded?.candidates).toHaveLength(2);
  });

  it("drops a row whose source track cannot be read", () => {
    expect(reviewRow(row({ source: { itemKey: "playlist:a" } }))).toBeNull();
  });

  it("keeps a missing row with no candidate", () => {
    const decoded = reviewRow(row({ status: "missing", chosen: null, candidates: [] }));

    expect(decoded?.chosen).toBeNull();
    expect(decoded?.candidates).toEqual([]);
  });

  it("scores a candidate with the engine's own function", () => {
    const exact = confidencePercent(sourceTrack, { ...sourceTrack, service: "youtube-music", id: "yt-9" });
    const live = confidencePercent(sourceTrack, candidate);

    expect(exact).toBe(100);
    expect(live).toBeGreaterThan(70);
    expect(live).toBeLessThan(100);
    expect(confidenceTone(98)).toBe("up");
    expect(confidenceTone(84)).toBe("down");
    expect(confidenceTone(64)).toBe("flat");
  });

  it("accepts every suggestion and skips the not-found rows", () => {
    const rows = [
      reviewRow(row({ id: 1, itemKey: "a" })),
      reviewRow(row({ id: 2, itemKey: "b", status: "missing", chosen: null, candidates: [] })),
      reviewRow(row({ id: 3, itemKey: "c", chosen: null })),
    ].flatMap((value) => (value === null ? [] : [value]));

    expect(acceptableCount(rows)).toBe(1);
    expect(missingCount(rows)).toBe(1);

    const accepted = acceptAllSuggestions(rows, new Map());

    expect([...accepted.keys()]).toEqual(["a"]);
    expect(reviewProgress(rows, accepted)).toEqual({ decided: 1, remaining: 2 });

    const skipped = skipAllMissing(rows, accepted);

    expect(reviewProgress(rows, skipped)).toEqual({ decided: 2, remaining: 1 });
  });

  it("builds the submission only when every row has a decision", () => {
    const rows = [
      reviewRow(row({ id: 1, itemKey: "a" })),
      reviewRow(row({ id: 2, itemKey: "b", status: "missing", chosen: null, candidates: [] })),
    ].flatMap((value) => (value === null ? [] : [value]));

    const decisions = new Map<string, Decision>([
      ["a", { kind: "accept", id: "yt-1" }],
    ]);

    expect(reviewSubmission(rows, decisions)).toBeNull();

    decisions.set("b", { kind: "skip" });

    expect(reviewSubmission(rows, decisions)).toEqual({
      decisions: [
        { itemKey: "a", decision: { choose: "yt-1" } },
        { itemKey: "b", decision: { skip: true } },
      ],
    });
  });

  it("passes a manually searched track through untouched", () => {
    const rows = [reviewRow(row({ id: 1, itemKey: "a" }))].flatMap((value) =>
      value === null ? [] : [value],
    );
    const manual = {
      service: "youtube-music" as const,
      id: "yt-42",
      title: "Night Bus Home",
      artists: ["Northbound"],
    };
    const decisions = new Map([["a", { kind: "manual" as const, track: manual }]]);

    expect(reviewSubmission(rows, decisions)?.decisions[0]?.decision).toEqual({
      manual,
    });
  });
});
