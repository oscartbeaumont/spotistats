import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportDependencies } from "./exportStore";
import { playlistArchiveName } from "~/lib/download";

const deps = {
  buildPlaylistCsv: vi.fn(),
  downloadTextFile: vi.fn(),
  playlistArchiveName,
} satisfies ExportDependencies;

import {
  activeExportsStorageKey,
  clearFinishedExports,
  exportJobs,
  interruptedExportMessage,
  persistActiveExports,
  readInterruptedExports,
  startPlaylistExports,
} from "./exportStore";

function memoryStorage() {
  const values = new Map<string, string>();

  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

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

  it("stores only the jobs a reload would interrupt", () => {
    const storage = memoryStorage();

    persistActiveExports(
      [
        { id: "p1", name: "Running", status: "running", progress: 0.5, error: null },
        { id: "p2", name: "Finished", status: "done", progress: 1, error: null },
      ],
      storage,
    );

    expect(storage.getItem(activeExportsStorageKey)).toBe(
      JSON.stringify([{ id: "p1", name: "Running" }]),
    );
  });

  it("clears the stored jobs once nothing is in flight", () => {
    const storage = memoryStorage();

    storage.setItem(activeExportsStorageKey, JSON.stringify([{ id: "p1", name: "X" }]));
    persistActiveExports(
      [{ id: "p1", name: "X", status: "done", progress: 1, error: null }],
      storage,
    );

    expect(storage.getItem(activeExportsStorageKey)).toBeNull();
  });

  it("restores interrupted jobs as failures and clears the entry", () => {
    const storage = memoryStorage();

    storage.setItem(
      activeExportsStorageKey,
      JSON.stringify([{ id: "p1", name: "Running" }]),
    );

    expect(readInterruptedExports(storage)).toEqual([
      {
        id: "p1",
        name: "Running",
        status: "error",
        progress: 0,
        error: interruptedExportMessage,
      },
    ]);
    expect(storage.getItem(activeExportsStorageKey)).toBeNull();
  });

  it("ignores storage it cannot read", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };

    expect(readInterruptedExports(broken)).toEqual([]);
    expect(() => persistActiveExports([], broken)).not.toThrow();
  });

  it("ignores a malformed stored entry", () => {
    const storage = memoryStorage();

    storage.setItem(activeExportsStorageKey, "{not json");

    expect(readInterruptedExports(storage)).toEqual([]);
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
