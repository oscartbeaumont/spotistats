import { describe, expect, it } from "vitest";

import { classifyImportJob, runImportJob, type ImportJobHooks } from "./importJob";

const hooks = (): ImportJobHooks & {
  readonly ran: string[];
  readonly failures: string[];
} => {
  const ran: string[] = [];
  const failures: string[] = [];

  return {
    ran,
    failures,
    runLastfm: async (job) => {
      ran.push(job.identityId);
    },
    fail: async (error) => {
      failures.push(error);
    },
  };
};

describe("classifying a history-import job", () => {
  it("recognises a Last.fm backfill", () => {
    expect(
      classifyImportJob({ kind: "lastfm-backfill", identityId: "identity-1" }),
    ).toEqual({
      kind: "lastfm-backfill",
      job: { kind: "lastfm-backfill", identityId: "identity-1" },
    });
  });

  it("leaves every file import to the browser endpoints", () => {
    for (const kind of [
      "spotify-extended",
      "apple-activity",
      "youtube-takeout",
      "archive",
      "csv",
    ]) {
      expect(classifyImportJob({ kind, fileName: "history.json" })).toEqual({
        kind: "client-driven",
      });
    }
  });

  it("reports a payload it cannot run", () => {
    expect(classifyImportJob({ kind: "something-new" })).toEqual({
      kind: "unknown",
    });
    expect(classifyImportJob(null)).toEqual({ kind: "unknown" });
    expect(classifyImportJob("lastfm-backfill")).toEqual({ kind: "unknown" });
  });
});

describe("dispatching a history-import job", () => {
  it("never fails a browser-driven file import", async () => {
    const spy = hooks();

    await runImportJob(
      { kind: "spotify-extended", fileName: "history.json" },
      spy,
    );

    expect(spy.ran).toEqual([]);
    expect(spy.failures).toEqual([]);
  });

  it("runs the Last.fm program for a backfill payload", async () => {
    const spy = hooks();

    await runImportJob(
      { kind: "lastfm-backfill", identityId: "identity-1" },
      spy,
    );

    expect(spy.ran).toEqual(["identity-1"]);
    expect(spy.failures).toEqual([]);
  });

  it("fails only a payload no importer owns", async () => {
    const spy = hooks();

    await runImportJob({ kind: "future-import" }, spy);

    expect(spy.ran).toEqual([]);
    expect(spy.failures).toEqual([
      "This import job is not one this build can run.",
    ]);
  });
});
