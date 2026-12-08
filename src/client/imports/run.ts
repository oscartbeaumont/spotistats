import { Effect, Predicate } from "effect";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import { HttpApiClient } from "effect/http-api";

import { Api } from "~/api";
import type {
  CreateImport,
  CsvMapping,
  ImportBatch,
  ImportBatchResult,
  ImportComplete,
  ImportKind,
} from "~/api/imports";
import type { JobRecord, JobStatus } from "~/api/jobs";
import { errorMessage } from "~/lib/errors";

import type { FormatSample } from "./format";
import { detectFormat, genericCsvHeaders } from "./formats";
import type {
  ImportWorkerEvent,
  ImportWorkerLike,
  StartImport,
} from "./protocol";
import {
  browserResumeStore,
  importKey,
  type ImportResumeRecord,
  type ImportResumeStore,
} from "./resume";

/**
 * The browser side of a file import: detect, create the job, feed the Worker,
 * post acknowledged batches and remember where to resume.
 *
 * Nothing here holds the file's contents. The Worker streams it, one 2,000-play
 * batch is in flight at a time, and only the last acknowledged batch index is
 * persisted. A closed tab therefore loses at most one batch, and the next
 * upload of the same file (same name, size and modified time) continues from
 * the server's answer rather than re-sending years of history.
 */

const SAMPLE_BYTES = 64 * 1024;
const DEFAULT_ATTEMPTS = 4;
const DEFAULT_DELAY_MS = 300;

export interface DetectedImport {
  readonly kind: ImportKind;
  readonly label: string;
  readonly headers: readonly string[] | null;
  readonly fileName: string;
  readonly size: number;
}

export type DetectImportResult =
  | { readonly ok: true; readonly format: DetectedImport }
  | {
      readonly ok: false;
      readonly error: string;
      readonly headers: readonly string[];
    };

const sampleOf = async (file: File): Promise<FormatSample> => {
  const bytes = new Uint8Array(await file.slice(0, SAMPLE_BYTES).arrayBuffer());

  return {
    name: file.name,
    bytes,
    text: new TextDecoder().decode(bytes),
  };
};

/**
 * Reads enough of the file to name its format, without parsing it.
 *
 * T31 can call this before showing the mapping step: a generic CSV comes back
 * with its headers, and an Apple export with columns this build does not know
 * fails with the headers it did find.
 */
export async function detectImport(file: File): Promise<DetectImportResult> {
  let sample: FormatSample;

  try {
    sample = await sampleOf(file);
  } catch (error) {
    return {
      ok: false,
      error: errorMessage(error),
      headers: [],
    };
  }

  const format = detectFormat(sample);

  if (format === null) {
    return {
      ok: false,
      error:
        "That file is not a history export Spotistats recognises. Upload a Spotify, Apple Music, YouTube Takeout, Spotistats archive or CSV file.",
      headers: [],
    };
  }

  return {
    ok: true,
    format: {
      kind: format.kind,
      label: format.label,
      headers: format.kind === "csv" ? genericCsvHeaders(sample) : null,
      fileName: file.name,
      size: file.size,
    },
  };
}

const clientFor = (baseUrl: string) =>
  Effect.runSync(
    HttpApiClient.make(Api, { baseUrl }).pipe(
      Effect.provide(fetchHttpClientLayer),
    ),
  );

type ImportClient = ReturnType<typeof clientFor>;

let sharedClient: ImportClient | null = null;

const client = (baseUrl?: string): ImportClient => {
  if (baseUrl !== undefined) return clientFor(baseUrl);

  if (sharedClient === null) {
    sharedClient = clientFor(
      typeof window === "undefined"
        ? "http://localhost"
        : window.location.origin,
    );
  }

  return sharedClient;
};

/**
 * The create payload while it is being assembled.
 *
 * `CreateImport` is readonly; a mapping is only added when the format has one,
 * so the object is built mutably first and passed once.
 */
interface CreateImportInput {
  kind: ImportKind;
  fileName: string;
  mapping?: CsvMapping;
}

/** The server calls one import run needs, injectable for tests. */
export interface ImportApi {
  getJob(id: string): Promise<JobRecord>;
  create(input: CreateImport): Promise<JobRecord>;
  postBatch(jobId: string, batch: ImportBatch): Promise<ImportBatchResult>;
  complete(jobId: string, input: ImportComplete): Promise<JobRecord>;
  cancel(jobId: string): Promise<JobRecord>;
}

export const browserImportApi = (baseUrl?: string): ImportApi => {
  const api = client(baseUrl);

  return {
    getJob: (id) => Effect.runPromise(api.jobs.get({ params: { id } })),
    create: (input) => Effect.runPromise(api.imports.create({ payload: input })),
    postBatch: (jobId, batch) =>
      Effect.runPromise(
        api.imports.batches({ params: { jobId }, payload: batch }),
      ),
    complete: (jobId, input) =>
      Effect.runPromise(
        api.imports.complete({ params: { jobId }, payload: input }),
      ),
    cancel: (id) => Effect.runPromise(api.jobs.cancel({ params: { id } })),
  };
};

/** The HTTP status a failed response carries, when it carries one. */
const responseStatus = (error: unknown): number | null => {
  if (!Predicate.hasProperty(error, "response")) return null;

  const response = error.response;

  if (!Predicate.hasProperty(response, "status")) return null;

  return typeof response.status === "number" ? response.status : null;
};

/**
 * A dropped connection, a Worker 5xx or a rate limit is worth retrying; a
 * declared 4xx answer (no session, no such job, too many jobs) is not.
 */
export const isTransientFailure = (error: unknown): boolean => {
  if (
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "TransportError")
  ) {
    return true;
  }

  if (Predicate.isTagged(error, "UpstreamError")) return true;

  const status = responseStatus(error);

  return status !== null && (status === 429 || status >= 500);
};

export const isNotFound = (error: unknown): boolean =>
  Predicate.isTagged(error, "NotFound") || responseStatus(error) === 404;

export interface RetryOptions {
  readonly attempts?: number;
  readonly baseDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

type Attempt<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: unknown };

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Runs one call, retrying only failures that a second try can fix. */
export const attemptWithRetry = async <A>(
  run: () => Promise<A>,
  options: RetryOptions = {},
): Promise<Attempt<A>> => {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  const base = Math.max(0, options.baseDelayMs ?? DEFAULT_DELAY_MS);
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (attempt >= attempts - 1 || !isTransientFailure(error)) {
        return { ok: false, error };
      }

      await sleep(base * 2 ** attempt);
    }
  }
};

/** The job statuses that still accept batches. */
const activeStatuses = new Set<JobStatus>([
  "queued",
  "running",
  "needs_review",
  "writing",
  "waiting_quota",
]);

export const isActiveJob = (status: JobStatus): boolean =>
  activeStatuses.has(status);

export type ImportRunEvent =
  | { readonly type: "job"; readonly jobId: string }
  | { readonly type: "format"; readonly kind: ImportKind }
  | {
      readonly type: "progress";
      readonly bytesRead: number;
      readonly bytesTotal: number;
      readonly plays: number;
    }
  | {
      readonly type: "batch";
      readonly index: number;
      readonly inserted: number;
      readonly duplicates: number;
    }
  | {
      readonly type: "done";
      readonly batches: number;
      readonly inserted: number;
      readonly duplicates: number;
      readonly skipped: number;
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly cancelled: boolean;
    };

export type ImportRunResult =
  | {
      readonly ok: true;
      readonly jobId: string;
      readonly batches: number;
      readonly inserted: number;
      readonly duplicates: number;
      readonly skipped: number;
    }
  | {
      readonly ok: false;
      readonly jobId: string | null;
      readonly error: string;
      readonly headers?: readonly string[];
      readonly cancelled: boolean;
    };

export interface ImportRunOptions {
  readonly file: File;
  readonly kind: ImportKind;
  readonly mapping?: CsvMapping;
  /** Resume a specific job instead of looking one up by the file. */
  readonly jobId?: string;
  /** Overrides the stored resume point, mostly for a retried run. */
  readonly resumeFrom?: number;
  readonly api?: ImportApi;
  readonly store?: ImportResumeStore;
  readonly workerFactory?: () => ImportWorkerLike;
  readonly onEvent?: (event: ImportRunEvent) => void;
  readonly signal?: AbortSignal;
  readonly retry?: RetryOptions;
}

const browserWorker = (): ImportWorkerLike =>
  // SAFETY: Vite bundles the sibling module as a Worker; the DOM Worker's
  // members satisfy the two-member interface the orchestrator uses.
  new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });

const recordFor = (
  jobId: string,
  kind: ImportKind,
  file: File,
  lastBatch: number,
): ImportResumeRecord => ({
  jobId,
  lastBatch,
  kind,
  fileName: file.name,
  size: file.size,
  lastModified: file.lastModified,
  updatedAt: Date.now(),
});

/** The stored batch index when a caller only knows the file. */
const resumePoint = async (
  store: ImportResumeStore,
  key: string,
): Promise<number> => {
  const saved = await store.get(key);

  return saved === null ? 0 : saved.lastBatch + 1;
};

/**
 * The resume point for this upload, and the job it belongs to.
 *
 * A finished job is not resumed: success means the file is already in, and a
 * failure still resumes after its last acknowledged batch under a new job id
 * because the plays themselves were written.
 */
const resolveJob = async (
  options: ImportRunOptions,
  api: ImportApi,
  store: ImportResumeStore,
  key: string,
): Promise<
  | { readonly ok: true; readonly jobId: string; readonly resumeFrom: number }
  | { readonly ok: false; readonly error: unknown }
> => {
  let resumeFrom = options.resumeFrom ?? 0;
  let jobId = options.jobId ?? null;

  if (jobId !== null) {
    return {
      ok: true,
      jobId,
      resumeFrom:
        options.resumeFrom === undefined
          ? await resumePoint(store, key)
          : options.resumeFrom,
    };
  }

  const saved = await store.get(key);

  if (saved !== null) {
    if (saved.kind !== options.kind) {
      await store.delete(key);
    } else {
      const existing = await attemptWithRetry(
        () => api.getJob(saved.jobId),
        options.retry,
      );

      if (!existing.ok) {
        if (!isNotFound(existing.error)) {
          return { ok: false, error: existing.error };
        }

        resumeFrom = saved.lastBatch + 1;
      } else if (isActiveJob(existing.value.status)) {
        return {
          ok: true,
          jobId: saved.jobId,
          resumeFrom: saved.lastBatch + 1,
        };
      } else if (existing.value.status === "succeeded") {
        // The same file is being uploaded again; idempotent ingest means this
        // is safe, and it is what a person expects from a fresh upload.
        await store.delete(key);
      } else {
        resumeFrom = saved.lastBatch + 1;
      }
    }
  }

  const input: CreateImportInput = {
    kind: options.kind,
    fileName: options.file.name,
  };

  if (options.mapping !== undefined) input.mapping = options.mapping;

  const created = await attemptWithRetry(
    () => api.create(input),
    options.retry,
  );

  if (!created.ok) return { ok: false, error: created.error };

  jobId = created.value.id;
  await store.put(key, recordFor(jobId, options.kind, options.file, -1));

  return { ok: true, jobId, resumeFrom };
};

interface Deferred<A> {
  readonly promise: Promise<A>;
  readonly resolve: (value: A) => void;
}

/**
 * A promise plus its resolver, so a Worker callback can settle a run once
 * without a mutable resolver living inside the loop that wrote it.
 */
const deferred = <A>(): Deferred<A> => {
  let resolveOnce: ((value: A) => void) | null = null;

  const promise = new Promise<A>((resolve) => {
    resolveOnce = resolve;
  });

  return {
    promise,
    resolve: (value: A) => {
      resolveOnce?.(value);
    },
  };
};

/**
 * Runs one import to completion, or to the first failure worth reporting.
 *
 * The returned union is the whole error surface: a parse error carries the
 * headers the file did have, and a cancel says so rather than looking like a
 * failure the person caused.
 */
export async function runImport(
  options: ImportRunOptions,
): Promise<ImportRunResult> {
  const emit = options.onEvent ?? (() => {});
  const api = options.api ?? browserImportApi();
  const store = options.store ?? browserResumeStore();
  const key = importKey(options.file);

  if (options.signal?.aborted === true) {
    return {
      ok: false,
      jobId: options.jobId ?? null,
      error: "Import stopped. Upload the file again to resume.",
      cancelled: true,
    };
  }

  const resolved = await resolveJob(options, api, store, key);

  if (!resolved.ok) {
    const message = errorMessage(resolved.error);

    emit({ type: "error", message, cancelled: false });

    return { ok: false, jobId: null, error: message, cancelled: false };
  }

  const jobId = resolved.jobId;
  const resumeFrom = resolved.resumeFrom;
  let worker: ImportWorkerLike;

  try {
    worker = (options.workerFactory ?? browserWorker)();
  } catch (error) {
    const message = errorMessage(error);

    await attemptWithRetry(
      () => api.complete(jobId, { ok: false, error: message.slice(0, 2_000) }),
      { attempts: 1 },
    );

    emit({ type: "error", message, cancelled: false });

    return { ok: false, jobId, error: message, cancelled: false };
  }

  emit({ type: "job", jobId });

  let inserted = 0;
  let duplicates = 0;
  let skipped = 0;
  let settled = false;
  const finished = deferred<ImportRunResult>();

  const settle = (result: ImportRunResult): void => {
    if (settled) return;

    settled = true;
    worker.terminate();
    finished.resolve(result);
  };

  const completeFailure = async (message: string) => {
    await attemptWithRetry(
      () => api.complete(jobId, { ok: false, error: message.slice(0, 2_000) }),
      { ...options.retry, attempts: 2 },
    );
  };

  const onAbort = () => {
    worker.postMessage({ type: "cancel" });

    void attemptWithRetry(() => api.cancel(jobId), {
      ...options.retry,
      attempts: 2,
    });

    emit({
      type: "error",
      message: "Import stopped. Upload the file again to resume.",
      cancelled: true,
    });

    settle({
      ok: false,
      jobId,
      error: "Import stopped. Upload the file again to resume.",
      cancelled: true,
    });
  };

  options.signal?.addEventListener("abort", onAbort, { once: true });

  const handle = async (message: ImportWorkerEvent) => {
    if (message.type === "detected") {
      emit({ type: "format", kind: message.kind });
      return;
    }

    if (message.type === "progress") {
      emit({
        type: "progress",
        bytesRead: message.bytesRead,
        bytesTotal: message.bytesTotal,
        plays: message.plays,
      });
      return;
    }

    if (message.type === "batch") {
      const posted = await attemptWithRetry(
        () =>
          api.postBatch(jobId, {
            index: message.index,
            bytesRead: message.bytesRead,
            bytesTotal: message.bytesTotal,
            plays: message.plays,
          }),
        options.retry,
      );

      if (settled) return;

      if (!posted.ok) {
        const failure = errorMessage(posted.error);

        await completeFailure(failure);
        emit({ type: "error", message: failure, cancelled: false });
        settle({ ok: false, jobId, error: failure, cancelled: false });

        return;
      }

      inserted += posted.value.inserted;
      duplicates += posted.value.duplicates;
      skipped += posted.value.skipped;

      await store.put(
        key,
        recordFor(jobId, options.kind, options.file, message.index),
      );

      emit({
        type: "batch",
        index: message.index,
        inserted: posted.value.inserted,
        duplicates: posted.value.duplicates,
      });

      worker.postMessage({ type: "ack", index: message.index });
      return;
    }

    if (message.type === "failed") {
      await store.delete(key);
      await completeFailure(message.error);

      if (settled) return;

      emit({ type: "error", message: message.error, cancelled: false });

      const failure: ImportRunResult =
        message.headers === undefined
          ? {
              ok: false,
              jobId,
              error: message.error,
              cancelled: false,
            }
          : {
              ok: false,
              jobId,
              error: message.error,
              headers: message.headers,
              cancelled: false,
            };

      settle(failure);
      return;
    }

    const totalSkipped = skipped + message.skipped;
    const completed = await attemptWithRetry(
      () =>
        api.complete(jobId, {
          ok: true,
          batches: message.batches,
          inserted,
          duplicates,
          skipped: totalSkipped,
        }),
      options.retry,
    );

    if (settled) return;

    if (!completed.ok) {
      const failure = errorMessage(completed.error);

      emit({ type: "error", message: failure, cancelled: false });
      settle({ ok: false, jobId, error: failure, cancelled: false });

      return;
    }

    await store.delete(key);

    emit({
      type: "done",
      batches: message.batches,
      inserted,
      duplicates,
      skipped: totalSkipped,
    });

    settle({
      ok: true,
      jobId,
      batches: message.batches,
      inserted,
      duplicates,
      skipped: totalSkipped,
    });
  };

  worker.onmessage = (event) => {
    void handle(event.data).catch((error: unknown) => {
      const failure = errorMessage(error);

      emit({ type: "error", message: failure, cancelled: false });
      settle({ ok: false, jobId, error: failure, cancelled: false });
    });
  };

  const start: StartImport = {
    type: "start",
    file: options.file,
    kind: options.kind,
    resumeFrom,
  };

  if (options.mapping !== undefined) {
    worker.postMessage({ ...start, mapping: options.mapping });
  } else {
    worker.postMessage(start);
  }

  const result = await finished.promise;

  options.signal?.removeEventListener("abort", onAbort);

  return result;
}