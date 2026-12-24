import { createEffect, onCleanup } from "solid-js";

import { capture, syncCompletedProperties } from "~/client/analytics";
import { api } from "~/client/api";
import {
  announceFirstSyncLanded,
  clearPendingFirstSync,
  firstSyncPendingRevision,
  pendingFirstSyncFor,
} from "~/client/firstSync";
import { useSession } from "~/client/session";
import { firstSyncWatchLimit } from "~/lib/firstSync";
import { firstSyncPollDelayMs } from "~/lib/overview";
import { toast } from "~/ui/Toast";

const isVisible = () =>
  typeof document !== "undefined" && document.visibilityState === "visible";

/**
 * Watches for the account's first sync from anywhere in the signed-in app.
 *
 * A person can turn history on and navigate away before the queued sync
 * finishes. This watcher polls while the tab is visible, records the value
 * moment once when plays appear, and tells an open waiting Overview to reload.
 * The pending flag lives in sessionStorage keyed by account id, so a reload
 * keeps watching and a signed-out or switched account never inherits the wait.
 */
export function FirstSyncWatcher() {
  const session = useSession();

  let disposed = false;
  let checking = false;
  let restartRequested = false;
  let listening = false;
  let timer: number | undefined;
  let backoffStep = 0;
  let checks = 0;

  const currentAccount = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.account.id : null;
  };

  const cancelTimer = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  const resetSchedule = () => {
    backoffStep = 0;
    checks = 0;
  };

  const stop = () => {
    cancelTimer();
    resetSchedule();
    restartRequested = false;
  };

  /**
   * The account whose first sync is waiting, or null. Reading the revision
   * makes writes from this tab re-check the sessionStorage flag.
   */
  const activeAccount = () => {
    const account = currentAccount();

    firstSyncPendingRevision();

    if (account === null) return null;

    return pendingFirstSyncFor(account) ? account : null;
  };

  function scheduleNext(): void {
    cancelTimer();

    if (disposed || !isVisible()) return;

    const account = activeAccount();

    if (account === null || checks >= firstSyncWatchLimit) return;

    const delay = firstSyncPollDelayMs(backoffStep);

    backoffStep += 1;
    timer = window.setTimeout(() => {
      timer = undefined;
      void pollFirstSync();
    }, delay);
  }

  async function pollFirstSync(): Promise<void> {
    if (disposed || checking) return;

    const account = activeAccount();

    if (account === null || !isVisible()) return;
    if (checks >= firstSyncWatchLimit) return;

    checking = true;
    cancelTimer();
    checks += 1;

    try {
      const all = await api.insights({ range: "all" });

      if (disposed) return;
      // A sign-out, account switch or hidden tab makes this answer stale; the
      // next trigger checks again for the account that is actually active.
      if (currentAccount() !== account) return;
      if (!isVisible()) return;
      if (!pendingFirstSyncFor(account)) return;

      const totalPlays = all.totals.listens;
      const synced = syncCompletedProperties({
        plays: totalPlays,
        everPlayed: false,
      });

      if (synced === null) return;

      // Clear before capturing so a concurrent check cannot record it twice.
      clearPendingFirstSync(account);
      capture("sync_completed", synced);
      toast("Your stats are ready", {
        description: `${totalPlays.toLocaleString()} plays are now in your overview.`,
      });
      announceFirstSyncLanded();
    } catch {
      // The wait keeps going; the next check tries again.
    } finally {
      checking = false;

      if (!disposed) {
        const accountNow = activeAccount();

        if (accountNow !== account) {
          resetSchedule();
          restartRequested = false;

          if (accountNow !== null && isVisible()) {
            void pollFirstSync();
          } else {
            stop();
          }
        } else if (restartRequested && isVisible()) {
          restartRequested = false;
          resetSchedule();
          void pollFirstSync();
        } else if (isVisible()) {
          scheduleNext();
        } else {
          cancelTimer();
        }
      }
    }
  }

  /** Check at once and start the backoff over after a fresh trigger. */
  function restart(): void {
    if (disposed) return;

    cancelTimer();
    resetSchedule();

    if (!isVisible() || activeAccount() === null) return;

    if (checking) {
      restartRequested = true;

      return;
    }

    void pollFirstSync();
  }

  const onVisibilityChange = () => {
    if (isVisible()) {
      restart();
    } else {
      cancelTimer();
    }
  };

  const listen = () => {
    if (listening || typeof document === "undefined") return;

    document.addEventListener("visibilitychange", onVisibilityChange);
    listening = true;
  };

  const unlisten = () => {
    if (!listening || typeof document === "undefined") return;

    document.removeEventListener("visibilitychange", onVisibilityChange);
    listening = false;
  };

  createEffect(
    () => activeAccount(),
    (account) => {
      if (account === null) {
        stop();
        unlisten();

        return;
      }

      listen();
      restart();
    },
  );

  onCleanup(() => {
    disposed = true;
    stop();
    unlisten();
  });

  return null;
}
