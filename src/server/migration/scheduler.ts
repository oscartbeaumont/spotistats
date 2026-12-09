import {
  decodeMigrateUserReport,
  failedUserReport,
  type MigrateUserReport,
} from "./report";

/**
 * The coordinator's scheduler, as a pure function (T37).
 *
 * The run must keep eight user workflows in flight and never re-run a user, no
 * matter where a Workflow replay resumes. Parsing the work into a state
 * transition keeps that rule testable without the platform: the workflow only
 * reads instance statuses, calls `planCycle`, starts the users it names, and
 * stores the returned state in its step result.
 */

export interface SchedulerState {
  readonly nextIndex: number;
  readonly active: ReadonlyArray<string>;
  readonly results: ReadonlyArray<MigrateUserReport>;
}

/** How many user workflows may run at once (the task's concurrency limit). */
export const migrationConcurrency = 8;

export type SlotOutcome =
  | { readonly kind: "active" }
  | { readonly kind: "done"; readonly report: unknown }
  | { readonly kind: "failed"; readonly error: string };

export interface CyclePlan {
  readonly state: SchedulerState;
  /** The users this cycle must start; they are already in `state.active`. */
  readonly starts: ReadonlyArray<string>;
  readonly complete: boolean;
}

export const initialSchedulerState: SchedulerState = {
  nextIndex: 0,
  active: [],
  results: [],
};

/** A finished user's report, or a failure when the output is unusable. */
const finishedResult = (
  spotifyUserId: string,
  outcome: SlotOutcome,
): MigrateUserReport => {
  if (outcome.kind === "failed") {
    return failedUserReport(spotifyUserId, outcome.error, 0);
  }

  if (outcome.kind === "done") {
    const report = decodeMigrateUserReport(outcome.report);

    if (report !== null && report.spotifyUserId === spotifyUserId) return report;
  }

  return failedUserReport(
    spotifyUserId,
    "The user workflow returned no usable report.",
    0,
  );
};

/**
 * Folds one round of outcomes into the state and picks the next users to start.
 *
 * A user absent from `outcomes` is still running: a status read that failed
 * must not start the same user twice.
 */
export const planCycle = (
  state: SchedulerState,
  users: ReadonlyArray<string>,
  outcomes: ReadonlyMap<string, SlotOutcome>,
  limit: number = migrationConcurrency,
): CyclePlan => {
  const active: string[] = [];
  const results = [...state.results];

  for (const spotifyUserId of state.active) {
    const outcome = outcomes.get(spotifyUserId);

    if (outcome === undefined || outcome.kind === "active") {
      active.push(spotifyUserId);
    } else {
      results.push(finishedResult(spotifyUserId, outcome));
    }
  }

  const starts: string[] = [];
  let nextIndex = state.nextIndex;

  while (active.length < limit && nextIndex < users.length) {
    const spotifyUserId = users[nextIndex];

    nextIndex += 1;

    if (spotifyUserId === undefined) break;

    active.push(spotifyUserId);
    starts.push(spotifyUserId);
  }

  return {
    state: { nextIndex, active, results },
    starts,
    complete: nextIndex >= users.length && active.length === 0,
  };
};

/**
 * Records a user whose workflow could not be started, so the slot frees up
 * and the report says why instead of leaving the run waiting forever.
 */
export const applyStartFailures = (
  state: SchedulerState,
  failures: ReadonlyMap<string, string>,
): SchedulerState => {
  if (failures.size === 0) return state;

  const active: string[] = [];
  const results = [...state.results];

  for (const spotifyUserId of state.active) {
    const error = failures.get(spotifyUserId);

    if (error === undefined) {
      active.push(spotifyUserId);
    } else {
      results.push(failedUserReport(spotifyUserId, error, 0));
    }
  }

  return { ...state, active, results };
};

/**
 * A short, stable FNV-1a digest, so two user ids that sanitise to the same
 * text still get different instance ids.
 */
const digest = (value: string): string => {
  let hash = 0x811c9dc5;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(36);
};

/**
 * Workflow instance and job ids are derived, so a retried start is the same
 * start. Workflows only accept letters, digits, `-` and `_` in an instance
 * id, but Spotify user ids can hold other characters (`carmen.l.j`), so those
 * are replaced and a digest of the original keeps the id unique.
 */
export const migrationJobId = (
  runId: string,
  spotifyUserId: string,
): string => {
  const safe = spotifyUserId.replaceAll(/[^A-Za-z0-9_-]/g, "_");

  return safe === spotifyUserId
    ? `migrate-${runId}-${spotifyUserId}`
    : `migrate-${runId}-${safe}-${digest(spotifyUserId)}`;
};
