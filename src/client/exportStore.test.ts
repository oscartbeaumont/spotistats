import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportDependencies } from "./exportStore";
import { playlistArchiveName } from "~/lib/download";

const deps = {
  buildPlaylistCsv: vi.fn(),
  downloadTextFile: vi.fn(),
  playlistArchiveName,
} satisfies ExportDependencies;

import {
  clearFinishedExports,
  exportJobs,
  startPlaylistExports,
} from "./exportStore";

const flush = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe("export store", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    clearFinishedExports();
    await flush();
  });

  it("runs each queued playlist and records a download", async () => {
    deps.buildPlaylistCsv.mockImplementation(
      async (_playlist, onProgress: (fraction: number) => void) => {
        onProgress(0.5);

        return { csv: "csv", trackCount: 3 };
      },
    );
    startPlaylistExports([{ name: "Morning Mix" }, { name: "Deep Focus" }], deps);
    await flush();
    await flush();
    const jobs = exportJobs();
    expect(jobs.map((job) => job.status)).toEqual(["done", "done"]);
    expect(deps.downloadTextFile).toHaveBeenCalledTimes(2);
    expect(deps.downloadTextFile).toHaveBeenCalledWith("Morning Mix.csv", "csv");
  });

  it("does not queue the same playlist twice", async () => {
    deps.buildPlaylistCsv.mockResolvedValue({ csv: "csv", trackCount: 3 });
    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    await flush();
    await flush();
    expect(exportJobs().filter((job) => job.id === "p1")).toHaveLength(1);
  });

  it("replaces a finished job instead of stacking a duplicate row", async () => {
    deps.buildPlaylistCsv.mockResolvedValue({ csv: "csv", trackCount: 3 });
    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    await flush();
    await flush();
    expect(exportJobs()).toHaveLength(1);

    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    await flush();
    await flush();
    expect(exportJobs()).toHaveLength(1);
    expect(exportJobs()[0]?.status).toBe("done");
  });

  it("records a failed export", async () => {
    deps.buildPlaylistCsv.mockRejectedValue(new Error("rate limited"));
    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    await flush();
    await flush();
    const [job] = exportJobs();
    expect(job?.status).toBe("error");
    expect(job?.error).toContain("rate limited");
  });

  it("disambiguates playlist names that sanitise to one file name", async () => {
    deps.buildPlaylistCsv.mockResolvedValue({ csv: "csv", trackCount: 1 });
    startPlaylistExports(
      [
        { id: "slash", name: "A/B" },
        { id: "colon", name: "A:B" },
      ],
      deps,
    );
    await flush();
    await flush();
    const names = (deps.downloadTextFile.mock.calls as unknown[][]).map(
      ([name]) => name,
    );

    expect(names).toEqual([
      "A_B.csv",
      "A_B (2).csv",
    ]);

    // Re-exporting the same playlist keeps its earlier name instead of
    // drifting to the next suffix.
    startPlaylistExports([{ id: "slash", name: "A/B" }], deps);
    await flush();
    await flush();
    expect(deps.downloadTextFile).toHaveBeenLastCalledWith("A_B.csv", "csv");
  });

  it("drops finished jobs on clear", async () => {
    deps.buildPlaylistCsv.mockResolvedValue({ csv: "csv", trackCount: 3 });
    startPlaylistExports([{ id: "p1", name: "Morning Mix" }], deps);
    await flush();
    await flush();
    expect(exportJobs()).toHaveLength(1);
    clearFinishedExports();
    expect(exportJobs()).toHaveLength(0);
  });
});
