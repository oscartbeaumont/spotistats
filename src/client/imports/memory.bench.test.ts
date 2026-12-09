import { mkdtempSync, openAsBlob, rmSync } from "node:fs";
import { appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parse } from "./formats/spotifyExtended";

/**
 * The manual 100 MB check behind T18's second acceptance criterion.
 *
 * It is skipped in CI because it writes a 100 MB file and runs for a few
 * seconds. Run it with:
 *
 *   IMPORT_BENCH=1 pnpm vitest run src/client/imports/memory.bench.test.ts
 *
 * The parser is fed a disk-backed Blob, the same way Safari and Chrome hand a
 * large `File` to a Worker, and peak JS heap is sampled while it streams.
 */
const enabled = process.env.IMPORT_BENCH === "1";

describe.skipIf(!enabled)("100 MB Spotify export", () => {
  it("parses without the tab's heap tracking the file size", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "spotistats-import-"));
    const file = path.join(directory, "Streaming_History_Audio_2023.json");
    const row = JSON.stringify({
      ts: "2023-05-01T12:00:00Z",
      ms_played: 210_000,
      master_metadata_track_name: "Midnight City",
      master_metadata_album_artist_name: "M83",
      master_metadata_album_album_name: "Hurry Up, We're Dreaming",
      spotify_track_uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    });
    const totalRows = 500_000;
    const rowsPerChunk = 2_000;

    writeFileSync(file, `[${row}`);

    for (let written = 1; written < totalRows; written += rowsPerChunk) {
      const count = Math.min(rowsPerChunk, totalRows - written);

      appendFileSync(file, `,${Array.from({ length: count }, () => row).join(",")}`);
    }

    appendFileSync(file, "]");

    const blob = await openAsBlob(file);
    const baseline = process.memoryUsage().heapUsed;
    let peak = baseline;
    let sample = 0;
    let plays = 0;

    for await (const play of parse(blob, {
      onProgress: () => {
        sample += 1;

        if (sample % 20 !== 0) return;

        peak = Math.max(peak, process.memoryUsage().heapUsed);
      },
    })) {
      void play;
      plays += 1;
    }

    peak = Math.max(peak, process.memoryUsage().heapUsed);

    const megabytes = (peak - baseline) / (1024 * 1024);

    console.log(
      `Parsed ${plays.toLocaleString("en")} plays from ${(blob.size / 1024 / 1024).toFixed(1)} MB; peak heap delta ${megabytes.toFixed(1)} MB`,
    );

    expect(plays).toBe(totalRows);
    expect(megabytes).toBeLessThan(300);

    rmSync(directory, { recursive: true, force: true });
  }, 120_000);
});