import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { CreateImport, ImportBatch, ImportBatchResult, ImportComplete } from "~/api/imports";
import type { JobRecord, JobStatus } from "~/api/jobs";
import type { HistoryPlay } from "~/server/services/model";

import type {
  ImportWorkerEvent,
  ImportWorkerLike,
  ImportWorkerRequest,
  StartImport,
} from "./protocol";
import { MemoryResumeStore, importKey } from "./resume";
import {
  attemptWithRetry,
  detectImport,
  isActiveJob,
  isTransientFailure,
  runImport,
  type ImportApi,
} from "./run";

const now = 1_700_000_000_000;

const jobRecord = (id: string, status: JobStatus): JobRecord => ({
  id,
  kind: "import",
  status,
  params: { kind: "spotify-extended" },
  progress: null,
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now,
  updatedAt: now,
  finishedAt: status === "succeeded" || status === "failed" ? now : null,
});

const play: HistoryPlay = {
  track: {
    service: "spotify",
    id: "track-1",
    title: "Midnight City",
    artists: ["M83"],
  },
  playedAtMs: now,
  msPlayed: 210_000,
  precision: "exact",
  sourcePlayId: "play-1",
};

const upload = (): File =>
  new File(
    [readFileSync(new URL("./fixtures/spotify-extended.json", import.meta.url), "utf8")],
    "spotify-extended.json",
    { lastModified: 7 },
  );

interface FakeCalls {
  readonly create: CreateImport[];
  readonly batches: ImportBatch[];
  readonly complete: ImportComplete[];
  readonly getJob: string[];
  readonly cancel: string[];
}

interface FakeApi extends ImportApi {
  readonly calls: FakeCalls;
}

const fakeApi = (
  getJobStatus: JobStatus = "running",
  overrides: Partial<ImportApi> = {},
): FakeApi => {
  const calls: FakeCalls = {
    create: [],
    batches: [],
    complete: [],
    getJob: [],
    cancel: [],
  };

  return {
    calls,
    getJob: async (id) => {
      calls.getJob.push(id);
      return jobRecord(id, getJobStatus);
    },
    create: async (input) => {
      calls.create.push(input);
      return jobRecord("job-1", "queued");
    },
    postBatch: async (jobId, batch): Promise<ImportBatchResult> => {
      void jobId;
      calls.batches.push(batch);
      return {
        index: batch.index,
        inserted: batch.plays.length,
        duplicates: 0,
        skipped: 0,
      };
    },
    complete: async (jobId, input) => {
      void jobId;
      calls.complete.push(input);
      return jobRecord("job-1", input.ok ? "succeeded" : "failed");
    },
    cancel: async (id) => {
      calls.cancel.push(id);
      return jobRecord(id, "cancelled");
    },
    ...overrides,
  };
};

class FakeWorker implements ImportWorkerLike {
  onmessage: ((event: MessageEvent<ImportWorkerEvent>) => void) | null = null;
  readonly sent: ImportWorkerRequest[] = [];
  terminated = false;
  onStart: ((start: StartImport) => void) | null = null;
  onAck: ((index: number) => void) | null = null;

  postMessage(message: ImportWorkerRequest): void {
    this.sent.push(message);

    if (message.type === "start") this.onStart?.(message);
    else if (message.type === "ack") this.onAck?.(message.index);
  }

  emit(event: ImportWorkerEvent): void {
    this.onmessage?.({ data: event } as MessageEvent<ImportWorkerEvent>);
  }

  terminate(): void {
    this.terminated = true;
  }
}

const retry = { baseDelayMs: 0, sleep: async () => {} };

describe("the import orchestrator", () => {
  it("creates a job, posts each batch and completes with the totals", async () => {
    const api = fakeApi();
    const store = new MemoryResumeStore();
    const worker = new FakeWorker();
    const events: string[] = [];

    worker.onStart = () => {
      worker.emit({
        type: "batch",
        index: 0,
        plays: [play],
        bytesRead: 50,
        bytesTotal: 100,
      });
    };
    worker.onAck = () => {
      worker.emit({ type: "done", batches: 1, plays: 1, skipped: 2 });
    };

    const result = await runImport({
      file: upload(),
      kind: "spotify-extended",
      api,
      store,
      workerFactory: () => worker,
      onEvent: (event) => events.push(event.type),
      retry,
    });

    expect(result).toMatchObject({
      ok: true,
      jobId: "job-1",
      batches: 1,
      inserted: 1,
      duplicates: 0,
      skipped: 2,
    });
    expect(api.calls.create).toHaveLength(1);
    expect(api.calls.batches).toHaveLength(1);
    expect(api.calls.complete[0]).toMatchObject({
      ok: true,
      batches: 1,
      inserted: 1,
      skipped: 2,
    });
    expect(worker.sent.filter((message) => message.type === "ack")).toHaveLength(1);
    expect(worker.terminated).toBe(true);
    expect(await store.get(importKey(upload()))).toBeNull();
    expect(events).toContain("done");
  });

  it("reuses an active job and starts after the last acknowledged batch", async () => {
    const api = fakeApi();
    const store = new MemoryResumeStore();
    const worker = new FakeWorker();
    const file = upload();

    await store.put(importKey(file), {
      jobId: "job-old",
      lastBatch: 2,
      kind: "spotify-extended",
      fileName: file.name,
      size: file.size,
      lastModified: file.lastModified,
      updatedAt: now,
    });

    let started: StartImport | null = null;

    worker.onStart = (start) => {
      started = start;
      worker.emit({ type: "done", batches: 0, plays: 0, skipped: 0 });
    };

    const result = await runImport({
      file,
      kind: "spotify-extended",
      api,
      store,
      workerFactory: () => worker,
      retry,
    });

    expect(api.calls.create).toHaveLength(0);
    expect(api.calls.getJob).toEqual(["job-old"]);
    expect(started).toMatchObject({ resumeFrom: 3 });
    expect(result).toMatchObject({ ok: true, jobId: "job-old" });
  });

  it("starts a new job after a finished one, at the next batch", async () => {
    const api = fakeApi("failed");
    const store = new MemoryResumeStore();
    const worker = new FakeWorker();
    const file = upload();

    await store.put(importKey(file), {
      jobId: "job-failed",
      lastBatch: 4,
      kind: "spotify-extended",
      fileName: file.name,
      size: file.size,
      lastModified: file.lastModified,
      updatedAt: now,
    });

    let started: StartImport | null = null;

    worker.onStart = (value) => {
      started = value;
      worker.emit({ type: "done", batches: 0, plays: 0, skipped: 0 });
    };

    await runImport({
      file,
      kind: "spotify-extended",
      api,
      store,
      workerFactory: () => worker,
      retry,
    });

    expect(api.calls.create).toHaveLength(1);
    expect(started).toMatchObject({ resumeFrom: 5 });
  });

  it("retries a dropped batch and still completes", async () => {
    const inner = fakeApi();
    let attempts = 0;
    const api: FakeApi = {
      ...inner,
      postBatch: async (jobId, batch) => {
        attempts += 1;

        if (attempts === 1) throw { reason: { _tag: "TransportError" } };

        return inner.postBatch(jobId, batch);
      },
    };
    const worker = new FakeWorker();

    worker.onStart = () => {
      worker.emit({
        type: "batch",
        index: 0,
        plays: [play],
        bytesRead: 10,
        bytesTotal: 10,
      });
    };
    worker.onAck = () =>
      worker.emit({ type: "done", batches: 1, plays: 1, skipped: 0 });

    const result = await runImport({
      file: upload(),
      kind: "spotify-extended",
      api,
      store: new MemoryResumeStore(),
      workerFactory: () => worker,
      retry,
    });

    expect(attempts).toBe(2);
    expect(result.ok).toBe(true);
  });

  it("closes the job and clears the resume point for a fatal parse error", async () => {
    const api = fakeApi();
    const store = new MemoryResumeStore();
    const worker = new FakeWorker();
    const file = upload();

    worker.onStart = () => {
      worker.emit({
        type: "failed",
        error: "This is not a Spotistats archive.",
        headers: ["A", "B"],
      });
    };

    const result = await runImport({
      file,
      kind: "spotify-extended",
      api,
      store,
      workerFactory: () => worker,
      retry,
    });

    expect(result).toMatchObject({
      ok: false,
      error: "This is not a Spotistats archive.",
      headers: ["A", "B"],
    });
    expect(api.calls.complete[0]).toMatchObject({
      ok: false,
      error: "This is not a Spotistats archive.",
    });
    expect(await store.get(importKey(file))).toBeNull();
  });

  it("cancels the job when the signal aborts and keeps the resume point", async () => {
    const api = fakeApi();
    const store = new MemoryResumeStore();
    const worker = new FakeWorker();
    const controller = new AbortController();
    const file = upload();

    worker.onStart = () => {
      queueMicrotask(() => controller.abort());
    };

    const result = await runImport({
      file,
      kind: "spotify-extended",
      api,
      store,
      workerFactory: () => worker,
      retry,
      signal: controller.signal,
    });

    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(api.calls.cancel).toEqual(["job-1"]);
    // The job is still resumable, so the pointer stays.
    expect(await store.get(importKey(file))).not.toBeNull();
  });

  it("detects a generic CSV and returns its headers", async () => {
    const file = new File(
      [readFileSync(new URL("./fixtures/generic.csv", import.meta.url), "utf8")],
      "history.csv",
    );
    const detected = await detectImport(file);

    expect(detected).toMatchObject({
      ok: true,
      format: {
        kind: "csv",
        headers: ["title", "artist", "album", "played_at", "ms_played"],
      },
    });
  });

  it("says no to a file it cannot recognise", async () => {
    const detected = await detectImport(
      new File(["just some text"], "notes.txt"),
    );

    expect(detected.ok).toBe(false);
  });
});

describe("retry decisions", () => {
  it("retries transport and 5xx failures but not a 409", () => {
    expect(isTransientFailure({ reason: { _tag: "TransportError" } })).toBe(true);
    expect(isTransientFailure({ response: { status: 503 } })).toBe(true);
    expect(isTransientFailure({ response: { status: 409 } })).toBe(false);
    expect(isTransientFailure({ _tag: "NotFound" })).toBe(false);
  });

  it("stops after the attempt budget", async () => {
    let calls = 0;

    const result = await attemptWithRetry(
      async () => {
        calls += 1;
        throw { response: { status: 500 } };
      },
      { attempts: 3, sleep: async () => {} },
    );

    expect(calls).toBe(3);
    expect(result.ok).toBe(false);
  });

  it("knows which job statuses still accept batches", () => {
    expect(isActiveJob("running")).toBe(true);
    expect(isActiveJob("queued")).toBe(true);
    expect(isActiveJob("succeeded")).toBe(false);
    expect(isActiveJob("cancelled")).toBe(false);
  });
});