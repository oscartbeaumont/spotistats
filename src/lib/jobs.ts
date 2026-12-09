import type {
  JobEvent,
  JobProgress,
  JobSnapshot,
  JobStatus,
} from "~/api/jobs";

/**
 * The progress snapshot a JobHub keeps for its job, shared with the client.
 *
 * The object's storage and `jobs.progress_json` both hold this value, and the
 * first message on a reconnected socket is the same shape, so the reducer and
 * the writer can never drift: everything goes through `applyJobEvent`.
 */

/** A job that has not published anything yet. */
export const initialJobSnapshot = (now: number): JobSnapshot => ({
  status: "queued",
  phase: null,
  progress: null,
  needsReview: null,
  quotaWait: null,
  done: null,
  failed: null,
  updatedAt: now,
});

export const isTerminal = (status: JobStatus): boolean =>
  status === "succeeded" || status === "failed" || status === "cancelled";

/** How often `progress_json` is allowed to be rewritten while progress streams. */
export const PROGRESS_WRITE_INTERVAL_MS = 1_000;

export interface ProgressWritePlan {
  /** Whether this event must write `progress_json` now. */
  readonly write: boolean;
  /**
   * When a skipped write must be flushed, as a storage alarm timestamp. Null
   * when the event writes immediately.
   */
  readonly flushAtMs: number | null;
}

/**
 * Decides whether a snapshot change is written through to `jobs.progress_json`.
 *
 * Streaming progress is throttled, but a status change is not: a job parked in
 * `needs_review` for days must have its review counts in D1 straight away.
 * A skipped write leaves a trailing flush behind so the last progress of a
 * burst still lands once the workflow goes quiet.
 */
export const progressWritePlan = (
  previous: JobSnapshot,
  snapshot: JobSnapshot,
  lastWriteAtMs: number,
  now: number,
  intervalMs = PROGRESS_WRITE_INTERVAL_MS,
): ProgressWritePlan => {
  const write =
    isTerminal(snapshot.status) ||
    snapshot.status !== previous.status ||
    now - lastWriteAtMs >= intervalMs;

  return write
    ? { write: true, flushAtMs: null }
    : { write: false, flushAtMs: lastWriteAtMs + intervalMs };
};

/**
 * The status an event leaves the job in.
 *
 * Progress and item events are part of whatever phase the job is in, so they
 * only promote a queued job; a review or quota wait survives them. Reaching
 * `writing` is a phase, because that is where the expected write scopes and
 * the quota behaviour differ.
 */
const statusAfter = (current: JobStatus, event: JobEvent): JobStatus => {
  switch (event.type) {
    case "phase":
      return event.phase === "writing" ? "writing" : "running";
    case "progress":
    case "item":
      return current === "queued" ? "running" : current;
    case "needs_review":
      return "needs_review";
    case "quota_wait":
      return "waiting_quota";
    case "done":
      return "succeeded";
    case "failed":
      return event.reason === "cancelled" ? "cancelled" : "failed";
  }
};

/**
 * Whether an event may still apply to a terminal snapshot.
 *
 * A terminal job only accepts a replay of its own terminal event, so the hub
 * can retry a D1 write without a late `done` rewriting a cancel (or a late
 * `failed` rewriting a success). Everything before `done`/`failed` is
 * accepted, because a running or queued job has no result to protect.
 */
export const acceptsEvent = (
  snapshot: JobSnapshot,
  event: JobEvent,
  now = snapshot.updatedAt,
): boolean =>
  !isTerminal(snapshot.status) ||
  applyJobEvent(snapshot, event, now).status === snapshot.status;

/** Applies one event, without touching storage; the caller persists the result. */
export const applyJobEvent = (
  current: JobSnapshot,
  event: JobEvent,
  now: number,
): JobSnapshot => {
  const status = statusAfter(current.status, event);

  switch (event.type) {
    case "phase":
      return { ...current, status, phase: event.phase, updatedAt: now };
    case "progress": {
      const progress: JobProgress =
        event.label === undefined
          ? { done: event.done, total: event.total }
          : { done: event.done, total: event.total, label: event.label };

      return {
        ...current,
        status,
        progress,
        updatedAt: now,
      };
    }
    case "item":
      // The row itself lives in the items table; the snapshot only tracks how
      // far the job has got.
      return { ...current, status, updatedAt: now };
    case "needs_review":
      return { ...current, status, needsReview: event.counts, updatedAt: now };
    case "quota_wait":
      return {
        ...current,
        status,
        quotaWait: { resumesAtMs: event.resumesAtMs },
        updatedAt: now,
      };
    case "done":
      return { ...current, status, done: { result: event.result }, updatedAt: now };
    case "failed":
      return {
        ...current,
        status,
        failed: { error: event.error, reason: event.reason ?? null },
        updatedAt: now,
      };
  }
};
