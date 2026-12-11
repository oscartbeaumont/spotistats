import { describe, expect, it } from "vitest";

import type { Capabilities } from "~/api";
import type { JobRecord, JobStatus } from "~/api/jobs";

import {
  backupCategories,
  backupDownloadHref,
  canReceiveLibrary,
  backupParams,
  defaultBackupInclude,
  csvMappingComplete,
  downloadExpiry,
  exportFilename,
  formatBytes,
  formatHoursLeft,
  guessCsvMapping,
  isActiveJob,
  jobDetail,
  jobNoun,
  jobStatusLabels,
  jobStatusTone,
  jobTitle,
  lastTransfer,
  latestBackfill,
  relativeTime,
  restoreItems,
  restoreItemsEmpty,
  restoreSkipped,
  serviceSummary,
  summariseCounts,
  writeSummary,
} from "./library";

const now = Date.UTC(2026, 1, 4, 12, 0, 0);

const job = (overrides: Partial<JobRecord> = {}): JobRecord => ({
  id: "job-1",
  kind: "backup",
  status: "running",
  params: {},
  progress: null,
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now - 60_000,
  updatedAt: now - 60_000,
  finishedAt: null,
  ...overrides,
});

const counts = {
  playlists: 3,
  likedTracks: 412,
  savedAlbums: 0,
  followedArtists: 0,
  history: 1_204,
};

describe("isActiveJob", () => {
  it("follows the statuses that still change", () => {
    const expected: Record<JobStatus, boolean> = {
      queued: true,
      running: true,
      needs_review: true,
      writing: true,
      waiting_quota: true,
      succeeded: false,
      failed: false,
      cancelled: false,
    };

    for (const [status, active] of Object.entries(expected)) {
      expect(isActiveJob(status as JobStatus)).toBe(active);
    }
  });
});

describe("jobNoun", () => {
  it("names the kind of work, not always a transfer", () => {
    expect(jobNoun(job({ kind: "backup", params: {} }))).toBe("Your backup");
    expect(jobNoun(job({ kind: "import", params: {} }))).toBe("Your import");
    expect(jobNoun(job({ kind: "merge", params: {} }))).toBe(
      "Your account merge",
    );
    expect(jobNoun(job({ kind: "restore", params: {} }))).toBe("Your restore");
    expect(jobNoun(job({ kind: "transfer", params: {} }))).toBe(
      "Your transfer",
    );
  });
});

describe("jobTitle", () => {
  it("names both ends of a transfer", () => {
    expect(
      jobTitle(
        job({
          kind: "transfer",
          params: {
            source: { type: "service", service: "spotify" },
            target: "youtube-music",
            items: { playlists: "all", likedTracks: true, savedAlbums: false, followedArtists: false },
            autoAccept: true,
          },
        }),
      ),
    ).toBe("Spotify → YouTube Music");
  });

  it("names a restore's file rather than a service", () => {
    expect(
      jobTitle(
        job({
          kind: "restore",
          params: {
            source: { type: "archive", uploadId: "upload-1" },
            target: "apple-music",
            items: { playlists: [], likedTracks: true, savedAlbums: false, followedArtists: false },
            autoAccept: true,
          },
        }),
      ),
    ).toBe("Archive → Apple Music");
  });

  it("names a backup's service", () => {
    expect(
      jobTitle(
        job({
          kind: "backup",
          params: {
            service: "spotify",
            include: { playlists: true, likedTracks: true, savedAlbums: true, followedArtists: true, history: true },
          },
        }),
      ),
    ).toBe("Backup · Spotify");
  });

  it("tells a Last.fm backfill apart from a file import", () => {
    expect(
      jobTitle(
        job({
          kind: "import",
          params: { kind: "lastfm-backfill", identityId: "identity-1" },
        }),
      ),
    ).toBe("Last.fm backfill");

    expect(
      jobTitle(
        job({
          kind: "import",
          params: { kind: "spotify-extended" },
        }),
      ),
    ).toBe("Spotify extended history import");

    expect(jobTitle(job({ kind: "import", params: { kind: "csv" } }))).toBe(
      "CSV import",
    );
  });

  it("falls back to the kind when the params predate the shape", () => {
    expect(jobTitle(job({ kind: "backup", params: { service: "gone" } }))).toBe(
      "Backup",
    );
  });
});

describe("backupParams", () => {
  it("only decodes a backup's own params", () => {
    expect(
      backupParams(
        job({
          params: {
            service: "lastfm",
            include: { playlists: false, likedTracks: false, savedAlbums: false, followedArtists: false, history: true },
          },
        }),
      )?.service,
    ).toBe("lastfm");

    expect(backupParams(job({ kind: "import", params: { kind: "csv", mapping: {} } }))).toBeNull();
  });
});

describe("jobDetail", () => {
  it("summarises a finished backup and its download window", () => {
    const finished = now - 2 * 60 * 60 * 1000;

    const detail = jobDetail(
      job({
        status: "succeeded",
        finishedAt: finished,
        result: {
          service: "spotify",
          filename: "spotistats-spotify-2026-02-04.json.gz",
          downloadUrl: "/api/backups/job-1/download",
          bytes: 100,
          counts,
        },
      }),
      now,
    );

    expect(detail).toContain("3 playlists · 412 liked tracks and 1 more");
    expect(detail).toContain("22 hours left to download");
  });

  it("reports a transfer's added and failed rows", () => {
    expect(
      jobDetail(
        job({
          kind: "transfer",
          status: "succeeded",
          result: { items: [], added: 1_190, skipped: 14, failed: 2, reportUrl: null },
        }),
      ),
    ).toBe("1,190 added · 14 skipped · 2 failed");
  });

  it("says an import added nothing because the plays were already in", () => {
    expect(
      jobDetail(
        job({
          kind: "import",
          params: { kind: "csv" },
          status: "succeeded",
          result: { batches: 1, inserted: 0, duplicates: 1_204, skipped: 0 },
        }),
      ),
    ).toBe("1,204 plays already in your history");
  });

  it("shows live progress while a row is running", () => {
    expect(
      jobDetail(
        job({
          progress: {
            status: "running",
            phase: "matching",
            progress: { done: 664, total: 1_204 },
            needsReview: null,
            quotaWait: null,
            done: null,
            failed: null,
            updatedAt: now,
          },
        }),
      ),
    ).toBe("664 of 1,204");
  });
});

const finished = (finishedAt: number) =>
  job({
    status: "succeeded",
    finishedAt,
    result: {
      service: "spotify",
      filename: "backup.json.gz",
      downloadUrl: "/api/backups/job-1/download",
      bytes: 1,
      counts,
    },
  });

describe("backupDownloadHref", () => {
  it("links a finished backup for a day", () => {
    expect(backupDownloadHref(finished(now - 60_000), now)).toBe(
      "/api/backups/job-1/download",
    );
  });

  it("stops linking once R2's lifecycle has removed it", () => {
    expect(
      backupDownloadHref(finished(now - 25 * 60 * 60 * 1000), now),
    ).toBeNull();
  });

  it("has no link while the backup is still running", () => {
    expect(backupDownloadHref(job({ status: "running" }))).toBeNull();
  });

  it("counts the hours left", () => {
    const expiry = now + 90 * 60 * 1000;

    expect(formatHoursLeft(expiry, now)).toBe("2 hours left to download");
    expect(formatHoursLeft(now + 30 * 60 * 1000, now)).toBe("1 hour left to download");
    expect(formatHoursLeft(now - 1, now)).toBeNull();
    expect(downloadExpiry(job({ kind: "import" }))).toBeNull();
  });
});

describe("summariseCounts", () => {
  it("keeps a short line for the row's right column", () => {
    expect(summariseCounts(counts)).toBe("3 playlists · 412 liked tracks and 1 more");
    expect(
      summariseCounts({
        playlists: 0,
        likedTracks: 0,
        savedAlbums: 0,
        followedArtists: 0,
        history: 1,
      }),
    ).toBe("1 play");
    expect(
      summariseCounts({
        playlists: 0,
        likedTracks: 0,
        savedAlbums: 0,
        followedArtists: 0,
        history: 0,
      }),
    ).toBe("Empty library");
  });
});

describe("lastTransfer", () => {
  it("takes the newest transfer's ends", () => {
    const summary = lastTransfer([
      job({
        kind: "transfer",
        createdAt: now - 3 * 24 * 60 * 60 * 1000,
        params: {
          source: { type: "service", service: "spotify" },
          target: "youtube-music",
          items: { playlists: "all", likedTracks: true, savedAlbums: false, followedArtists: false },
          autoAccept: true,
        },
      }),
      job({ id: "backup", kind: "backup" }),
    ]);

    expect(summary?.from).toBe("spotify");
    expect(summary?.to).toBe("youtube-music");
  });

  it("ignores restores and a list with no transfer", () => {
    expect(lastTransfer([job({ kind: "restore" })])).toBeNull();
    expect(lastTransfer([])).toBeNull();
  });
});

describe("latestBackfill", () => {
  it("finds the newest backfill, optionally for one connection", () => {
    const older = job({
      id: "old",
      kind: "import",
      params: { kind: "lastfm-backfill", identityId: "a" },
      createdAt: now - 10_000,
    });
    const newer = job({
      id: "new",
      kind: "import",
      params: { kind: "lastfm-backfill", identityId: "b" },
      createdAt: now,
    });

    expect(latestBackfill([older, newer], null)?.id).toBe("new");
    expect(latestBackfill([older, newer], "a")?.id).toBe("old");
    expect(latestBackfill([job({ kind: "backup" })], null)).toBeNull();
  });
});

describe("relativeTime", () => {
  it("reads a clock skew as just now rather than the future", () => {
    expect(relativeTime(now + 5_000, now)).toBe("just now");
    expect(relativeTime(now - 30_000, now)).toBe("just now");
  });

  it("moves through minutes, hours and days", () => {
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(relativeTime(now - 60 * 60_000, now)).toBe("1 hour ago");
    expect(relativeTime(now - 3 * 24 * 60 * 60_000, now)).toBe("3 days ago");
    expect(relativeTime(now - 30 * 24 * 60 * 60_000, now)).toBe("on 5 Jan");
  });
});

describe("formatBytes", () => {
  it("keeps a file size readable", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(64 * 1024)).toBe("64 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
  });
});

describe("exportFilename", () => {
  it("dates the file so two exports never collide", () => {
    expect(exportFilename("json", Date.UTC(2026, 1, 4, 12))).toBe(
      "spotistats-plays-2026-02-04.json",
    );
  });
});

describe("guessCsvMapping", () => {
  it("finds the usual Spotify and Apple column names", () => {
    expect(
      guessCsvMapping(["Track Name", "Artist Name", "Album Name", "Played At", "ms Played"]),
    ).toEqual({
      title: "Track Name",
      artist: "Artist Name",
      album: "Album Name",
      playedAt: "Played At",
      msPlayed: "ms Played",
    });
  });

  it("guesses nothing rather than the wrong thing", () => {
    const guess = guessCsvMapping(["A", "B"]);

    expect(guess.title).toBe("A");
    expect(guess.artist).toBe("");
    expect(guess.playedAt).toBe("");
    expect(csvMappingComplete(guess)).toBe(false);
  });

  it("accepts a complete mapping", () => {
    expect(
      csvMappingComplete({ title: "Song", artist: "Artist", playedAt: "Date" }),
    ).toBe(true);
  });
});

describe("status labels", () => {
  it("names every status and groups them for the chip", () => {
    expect(jobStatusLabels.needs_review).toBe("Needs review");
    expect(jobStatusTone("running")).toBe("run");
    expect(jobStatusTone("needs_review")).toBe("review");
    expect(jobStatusTone("waiting_quota")).toBe("wait");
    expect(jobStatusTone("succeeded")).toBe("done");
    expect(jobStatusTone("failed")).toBe("failed");
    expect(jobStatusTone("cancelled")).toBe("neutral");
  });
});


const capabilities = (overrides: {
  playlists?: "none" | "read" | "readwrite";
  likedTracks?: "none" | "read" | "readwrite";
  savedAlbums?: "none" | "read" | "readwrite";
  followedArtists?: "none" | "read" | "readwrite";
  history?: "none" | "exact" | "approx";
  fileImport?: boolean;
} = {}): Capabilities => ({
  signIn: true,
  history: {
    api: overrides.history ?? "exact",
    backfill: false,
    fileImport: overrides.fileImport ?? true,
  },
  nowPlaying: true,
  topLists: "full",
  library: {
    playlists: overrides.playlists ?? "readwrite",
    likedTracks: overrides.likedTracks ?? "readwrite",
    savedAlbums: overrides.savedAlbums ?? "readwrite",
    followedArtists: overrides.followedArtists ?? "readwrite",
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
});

describe("backupCategories", () => {
  it("drops a category the service cannot read but keeps history", () => {
    const options = backupCategories(capabilities({ savedAlbums: "none" }));

    expect(options.map((option) => [option.key, option.available])).toEqual([
      ["playlists", true],
      ["likedTracks", true],
      ["savedAlbums", false],
      ["followedArtists", true],
      ["history", true],
    ]);
  });

  it("keeps history available with no library at all", () => {
    const options = backupCategories(null);

    expect(options.find((option) => option.key === "history")?.available).toBe(true);
    expect(options.find((option) => option.key === "playlists")?.available).toBe(false);
  });
});

describe("defaultBackupInclude", () => {
  it("selects what the service can read and always history", () => {
    expect(
      defaultBackupInclude(capabilities({ savedAlbums: "none" })),
    ).toEqual({
      playlists: true,
      likedTracks: true,
      savedAlbums: false,
      followedArtists: true,
      history: true,
    });
  });
});

describe("restoreItems", () => {
  const counts = {
    playlists: 2,
    likedTracks: 10,
    savedAlbums: 1,
    followedArtists: 4,
    history: 100,
  };

  it("asks for all playlists and each supported, non-empty category", () => {
    expect(restoreItems(capabilities(), counts)).toEqual({
      playlists: "all",
      likedTracks: true,
      savedAlbums: true,
      followedArtists: true,
    });

    expect(restoreItemsEmpty(restoreItems(capabilities(), counts))).toBe(false);
  });

  it("leaves out a category the target cannot write", () => {
    const items = restoreItems(
      capabilities({ playlists: "read", followedArtists: "none" }),
      counts,
    );

    expect(items.playlists).toEqual([]);
    expect(items.followedArtists).toBe(false);
    expect(restoreSkipped(capabilities({ playlists: "read", followedArtists: "none" }), counts)).toEqual([
      "playlists",
      "followed artists",
    ]);
  });

  it("writes nothing when the archive is empty or the target cannot write", () => {
    const empty = {
      playlists: 0,
      likedTracks: 0,
      savedAlbums: 0,
      followedArtists: 0,
      history: 0,
    };

    expect(restoreItemsEmpty(restoreItems(capabilities(), empty))).toBe(true);
    expect(
      restoreItemsEmpty(restoreItems(capabilities({ playlists: "read", likedTracks: "read", savedAlbums: "read", followedArtists: "none" }), counts)),
    ).toBe(true);
  });
});

describe("serviceSummary", () => {
  it("names the categories a connection gives you", () => {
    expect(serviceSummary(capabilities())).toBe(
      "History, playlists, liked songs, saved albums, followed artists",
    );
    expect(
      serviceSummary(
        capabilities({
          history: "none",
          fileImport: false,
          playlists: "read",
          likedTracks: "read",
          savedAlbums: "none",
          followedArtists: "none",
        }),
      ),
    ).toBe("Playlists, liked songs");
  });
});
describe("canReceiveLibrary", () => {
  it("needs at least one writable category", () => {
    expect(canReceiveLibrary(capabilities())).toBe(true);
    expect(writeSummary(capabilities())).toBe(
      "Writes playlists, liked songs, saved albums, followed artists",
    );
    expect(
      canReceiveLibrary(
        capabilities({
          playlists: "read",
          likedTracks: "read",
          savedAlbums: "read",
          followedArtists: "none",
        }),
      ),
    ).toBe(false);
  });
});

describe("an import's live detail", () => {
  it("shows the rows checked rather than a byte count", () => {
    expect(
      jobDetail(
        job({
          kind: "import",
          params: { kind: "csv" },
          progress: {
            status: "running",
            phase: "importing",
            progress: { done: 2_048, total: 4_096, label: "8 plays checked" },
            needsReview: null,
            quotaWait: null,
            done: null,
            failed: null,
            updatedAt: now,
          },
        }),
      ),
    ).toBe("8 plays checked");
  });
});
