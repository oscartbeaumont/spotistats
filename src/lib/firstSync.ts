/**
 * The first-sync pending flag, shared by the places that turn history on and
 * the client watcher that waits for the plays to arrive.
 *
 * The stored value is the signed-in account's id, so a flag left behind by one
 * account cannot trigger a sync-completed event for another after a logout or
 * switch. The helpers take the storage so they are testable without a DOM.
 */

/** Where sessionStorage records the account waiting for its first sync. */
export const firstSyncPendingKey = "ss-first-sync-pending";

/** How many checks the watcher makes before giving up for this wait. */
export const firstSyncWatchLimit = 30;

export type PendingSyncStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

/** The account id with a pending first sync, or null when there is none. */
export function readPendingFirstSync(
  storage: PendingSyncStorage | undefined,
): string | null {
  if (storage === undefined) return null;

  try {
    const value = storage.getItem(firstSyncPendingKey);

    return value === null || value.length === 0 ? null : value;
  } catch {
    return null;
  }
}

/** Whether this account is the one waiting for its first sync. */
export function isFirstSyncPending(
  storage: PendingSyncStorage | undefined,
  accountId: string,
): boolean {
  return (
    accountId.length > 0 && readPendingFirstSync(storage) === accountId
  );
}

/**
 * Marks the account as waiting. Returns whether the stored value changed, so
 * the watcher only checks immediately when the flag is newly set.
 */
export function markFirstSyncPending(
  storage: PendingSyncStorage | undefined,
  accountId: string,
): boolean {
  if (storage === undefined || accountId.length === 0) return false;

  try {
    if (storage.getItem(firstSyncPendingKey) === accountId) return false;

    storage.setItem(firstSyncPendingKey, accountId);

    return true;
  } catch {
    return false;
  }
}

/**
 * Clears the waiting flag. With an account id it only clears that account's
 * flag, so a stale response cannot erase another account's wait.
 */
export function clearFirstSyncPending(
  storage: PendingSyncStorage | undefined,
  accountId?: string,
): boolean {
  if (storage === undefined) return false;

  try {
    const current = storage.getItem(firstSyncPendingKey);

    if (current === null) return false;
    if (accountId !== undefined && current !== accountId) return false;

    storage.removeItem(firstSyncPendingKey);

    return true;
  } catch {
    return false;
  }
}
