import { createSignal } from "solid-js";

import {
  clearFirstSyncPending as clearStoredPending,
  isFirstSyncPending as isStoredPending,
  markFirstSyncPending as markStoredPending,
  type PendingSyncStorage,
} from "~/lib/firstSync";

/**
 * The shared first-sync state.
 *
 * The watcher owns polling, while the places that turn history on mark the
 * account pending. A revision signal wakes the watcher when the flag changes,
 * and the landed signal tells an open waiting Overview to reload its numbers.
 */

const [firstSyncPendingRevision, setFirstSyncPendingRevision] =
  createSignal(0);
const [firstSyncLanded, setFirstSyncLanded] = createSignal(0);

export { firstSyncLanded, firstSyncPendingRevision };

const browserStorage = (): PendingSyncStorage | undefined =>
  typeof window === "undefined" ? undefined : window.sessionStorage;

/** Whether this account is waiting for its first sync in this tab. */
export function pendingFirstSyncFor(accountId: string): boolean {
  return isStoredPending(browserStorage(), accountId);
}

/** Marks history as waiting for its first sync and wakes the watcher. */
export function markPendingFirstSync(accountId: string): void {
  if (markStoredPending(browserStorage(), accountId)) {
    setFirstSyncPendingRevision((value) => value + 1);
  }
}

/** Clears the wait before recording it, so concurrent checks cannot repeat it. */
export function clearPendingFirstSync(accountId: string): void {
  if (clearStoredPending(browserStorage(), accountId)) {
    setFirstSyncPendingRevision((value) => value + 1);
  }
}

/** Tells an open waiting Overview that its plays have arrived. */
export function announceFirstSyncLanded(): void {
  setFirstSyncLanded((value) => value + 1);
}
