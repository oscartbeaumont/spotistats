import { describe, expect, it } from "vitest";

import {
  browserResumeStore,
  importKey,
  MemoryResumeStore,
  type ImportResumeRecord,
} from "./resume";

const keyFor = (name: string, size: number, lastModified = 0): string =>
  importKey({ name, size, lastModified });

const record = (jobId: string, lastBatch: number): ImportResumeRecord => ({
  jobId,
  lastBatch,
  kind: "spotify-extended",
  fileName: "history.json",
  size: 100,
  lastModified: 7,
  updatedAt: 1,
});

describe("the import resume store", () => {
  it("keys the same upload together and another size apart", () => {
    expect(keyFor("history.json", 100)).toBe(keyFor("history.json", 100));
    expect(keyFor("history.json", 100)).not.toBe(keyFor("history.json", 101));
  });

  it("stores, replaces and deletes a resume point", async () => {
    const store = new MemoryResumeStore();
    const key = "resume-test-memory";

    expect(await store.get(key)).toBeNull();

    await store.put(key, record("job-1", 2));
    expect(await store.get(key)).toMatchObject({ jobId: "job-1", lastBatch: 2 });

    await store.put(key, record("job-2", 5));
    expect(await store.get(key)).toMatchObject({ jobId: "job-2", lastBatch: 5 });

    await store.delete(key);
    expect(await store.get(key)).toBeNull();
  });

  it("falls back to memory when the browser has no IndexedDB", async () => {
    const store = browserResumeStore();
    const key = "resume-test-browser";

    await store.put(key, record("job-browser", 1));

    expect(await store.get(key)).toMatchObject({
      jobId: "job-browser",
      lastBatch: 1,
    });

    await store.delete(key);
  });
});
