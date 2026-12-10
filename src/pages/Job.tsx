import { useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";

import type { ServiceId } from "~/api";
import type { JobItem, JobRecord, JobSnapshot, JobStatus } from "~/api/jobs";
import { apiFailureMessage } from "~/client/api";
import { subscribeJob, type JobSubscription } from "~/client/jobs";
import { reportFileName, transferApi } from "~/client/transfer";
import { forgetUnseen } from "~/client/unseen";
import { isTerminal } from "~/lib/jobs";
import {
  flipRows,
  motionTokens,
  prefersReducedMotion,
  springIn,
  staggerStyle,
  tween,
} from "~/lib/motion";
import type { TrackRef } from "~/server/services/model";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "~/ui/Dialog";
import { ProgressBar } from "~/ui/ProgressBar";
import { Tile } from "~/ui/Tile";
import { toast } from "~/ui/Toast";
import { Button, buttonStyles } from "~/ui/Button";
import { Skeleton } from "~/ui/Skeleton";
import { serviceLabel } from "~/ui/services";
import {
  acceptableCount,
  acceptAllSuggestions,
  confidencePercent,
  decodeTransferParams,
  decodeTransferResult,
  missingCount,
  progressDetail,
  progressHeadline,
  progressPercent,
  relativeLabel,
  resumeLabel,
  reviewProgress,
  reviewRow,
  reviewSubmission,
  shortJobId,
  skipAllMissing,
  timeUntilLabel,
  transferCounts,
  transferPhases,
  transferTitle,
  type Decision,
  type DecisionMap,
  type ReviewRow,
} from "~/lib/transfer";

import { LoadFailure } from "~/components/LoadFailure";
import { StatusChip } from "~/components/library/StatusChip";
import { DownloadIcon, RetryIcon, WarnIcon } from "~/components/transfer/icons";
import { MoreOptions } from "~/components/transfer/MoreOptions";
import { PhaseList, StepSegments, Stepper, type Step } from "~/components/transfer/Stepper";
import { ConfidenceChip, ReviewRowCard, TrackLine } from "~/components/transfer/TrackLine";

/**
 * One transfer job (ARCHITECTURE §8, DESIGN.md → Job page).
 *
 * The D1 row is the source of truth and the JobHub socket is the stream; when
 * the socket cannot open, `subscribeJob` polls the row instead, so the page
 * reads the same snapshot either way. Review decisions live here until they
 * are submitted, because every uncertain row needs one before writing starts.
 */

const phaseSteps = (phases: readonly { name: string; state: string }[]): readonly Step[] =>
  phases.map((phase) => ({
    label: phase.name,
    state:
      phase.state === "done"
        ? "done"
        : phase.state === "active"
          ? "current"
          : phase.state === "stopped"
            ? "stopped"
            : "upcoming",
  }));

/** A page of stored items as review rows, dropping any that cannot be read. */
const toRows = (items: readonly JobItem[]): readonly ReviewRow[] =>
  items.flatMap((item) => {
    const row = reviewRow(item);

    return row === null ? [] : [row];
  });

/** Focus follows the row that collapsed out, so a keyboard review never stops. */
const focusNextRow = () => {
  if (typeof window === "undefined") return;

  window.requestAnimationFrame(() => {
    document.querySelector<HTMLElement>("[data-review-row]")?.focus();
  });
};

export default function JobPage() {
  const params = useParams();
  const id = params.id ?? "";

  /*
   * The subscription is created after hydration, not during the component's
   * render: `subscribeJob` writes to its store as it connects, and a write into
   * an owned scope is refused by Solid's development guard. The page renders
   * its skeleton until then, which is the same shape either way.
   */
  const [subscription, setSubscription] = createSignal<JobSubscription | null>(null);
  const live = () => subscription()?.state ?? null;
  const [record, setRecord] = createSignal<JobRecord | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [reviewRows, setReviewRows] = createSignal<readonly ReviewRow[]>([]);
  const [missingRows, setMissingRows] = createSignal<readonly ReviewRow[]>([]);
  const [matchedRows, setMatchedRows] = createSignal<readonly ReviewRow[]>([]);
  const [matchedTotal, setMatchedTotal] = createSignal(0);
  const [recentRows, setRecentRows] = createSignal<readonly JobItem[]>([]);
  const [written, setWritten] = createSignal(0);
  const [failedItems, setFailedItems] = createSignal(0);
  const [skippedItems, setSkippedItems] = createSignal(0);
  const [decisions, setDecisions] = createSignal<DecisionMap>(new Map());
  const [tab, setTab] = createSignal<"review" | "missing" | "matched">("review");
  const [submitting, setSubmitting] = createSignal(false);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [cancelOpen, setCancelOpen] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  const [rowFocus, setRowFocus] = createSignal(0);
  /** Rows already decided, still on screen while they collapse out. */
  const [resolving, setResolving] = createSignal<ReadonlySet<string>>(new Set());

  const snapshot = () => live()?.snapshot ?? record()?.progress ?? null;
  const status = (): JobStatus =>
    live()?.snapshot?.status ?? record()?.status ?? "queued";
  const jobParams = createMemo(() => decodeTransferParams(record()?.params ?? null));
  const result = createMemo(
    () => decodeTransferResult(record()?.result ?? null) ?? decodeTransferResult(snapshot()?.done?.result ?? null),
  );
  const title = () => transferTitle(jobParams());
  const target = (): ServiceId | null => jobParams()?.target ?? null;
  const phases = () => {
    const current = snapshot();

    return current === null ? null : transferPhases(current);
  };

  const counts = () => {
    const current = snapshot();

    return current === null ? null : transferCounts(current);
  };

  const percent = () => {
    const current = snapshot();

    return current === null ? null : progressPercent(current);
  };

  const undecided = (rows: readonly ReviewRow[]) =>
    rows.filter((row) => !decisions().has(row.itemKey));

  const visibleReview = () => undecided(reviewRows());
  const visibleMissing = () => undecided(missingRows());
  const toDecide = () => [...reviewRows(), ...missingRows()];
  const remaining = () => reviewProgress(toDecide(), decisions()).remaining;

  // The five most recent matches, newest first, so a fresh row is at the top
  // where the eye already is.
  const recent = createMemo((): readonly JobItem[] => {
    const streamed = live()?.items ?? [];

    return streamed.length > 0 ? streamed.slice(-5).reverse() : recentRows();
  });

  /*
   * The live socket writes the rows, so there is no list update here to wrap in
   * `flipRows`; the flip runs after the DOM has the new order instead. Each row
   * starts where it was last seen and slides into place. Reduced motion and a
   * list that is not mounted simply update.
   */
  let recentTops = new Map<string, number>();

  createEffect(
    () => recent().map((item) => item.itemKey).join("|"),
    () => {
      window.requestAnimationFrame(() => {
        const list = document.querySelector<HTMLElement>("[data-recent-list]");

        if (list === null || prefersReducedMotion()) return;

        const tops = new Map<string, number>();

        for (const row of list.querySelectorAll<HTMLElement>("[data-row-key]")) {
          const key = row.dataset["rowKey"];

          if (key === undefined) continue;

          const top = row.getBoundingClientRect().top;
          const was = recentTops.get(key);

          tops.set(key, top);

          if (was === undefined) continue;

          const moved = was - top;

          if (Math.abs(moved) < 1) continue;

          row.animate(
            [{ transform: `translateY(${moved}px)` }, { transform: "none" }],
            {
              duration: motionTokens.enter,
              easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
            },
          );
        }

        recentTops = tops;
      });
    },
  );

  const allOf = async (status: "review" | "missing"): Promise<readonly JobItem[]> => {
    const rows: JobItem[] = [];
    let cursor: number | undefined;

    for (let page = 0; page < 20; page += 1) {
      const answer = await transferApi.items(id, { status, cursor, limit: 500 });

      rows.push(...answer.items);

      if (answer.nextCursor === null) break;

      cursor = answer.nextCursor;
    }

    return rows;
  };

  /*
   * Only the newest run may write. An overlapping refresh starts before the
   * previous one has answered, and a slow older answer would otherwise put
   * stale rows (or a stale count) back on screen.
   */
  let itemsGeneration = 0;

  const loadItems = async () => {
    if (id === "") return;

    const mine = ++itemsGeneration;

    try {
      const [review, missing, matched, newest] = await Promise.all([
        allOf("review"),
        allOf("missing"),
        transferApi.items(id, { status: "matched", limit: 50 }),
        transferApi.items(id, { status: "matched", limit: 5, order: "desc" }),
      ]);

      if (mine !== itemsGeneration) return;

      setReviewRows(toRows(review));
      setMissingRows(toRows(missing));
      setMatchedRows(toRows(matched.items));
      setMatchedTotal(matched.total);
      setRecentRows(newest.items);

      if (status() === "succeeded" || status() === "failed" || status() === "cancelled") {
        const [writtenPage, failedPage, skippedPage] = await Promise.all([
          transferApi.items(id, { status: "written", limit: 1 }),
          transferApi.items(id, { status: "failed", limit: 1 }),
          transferApi.items(id, { status: "skipped", limit: 1 }),
        ]);

        if (mine !== itemsGeneration) return;

        setWritten(writtenPage.total);
        setFailedItems(failedPage.total);
        setSkippedItems(skippedPage.total);
      }
    } catch (error) {
      if (mine !== itemsGeneration) return;

      setActionError(apiFailureMessage(error));
    }
  };

  const loadJob = async () => {
    if (id === "") return;

    try {
      setRecord(await transferApi.job(id));
      setLoadError(null);
    } catch (error) {
      setLoadError(apiFailureMessage(error));
    }
  };

  onSettled(() => {
    setSubscription(subscribeJob(id));
    void loadJob();
    // The first read already covers the current status, so seed the comparison
    // once it lands. Without this the refresh effect treats its own first run
    // as a change and reads every item page a second time.
    void loadItems().finally(() => {
      lastStatus = status();
      primed = true;
    });
  });

  // Item lists follow the job: a status change or 50 more matches refresh them.
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStatus: JobStatus | null = null;
  let primed = false;

  createEffect(
    () => {
      const current = snapshot();
      const counts = `${current?.status}|${current?.needsReview?.review}|${current?.needsReview?.missing}`;

      // While a review is open the rows are the person's workspace: a progress
      // tick must not rebuild the list under an open "more options" sheet.
      return current?.status === "needs_review"
        ? counts
        : `${counts}|${Math.floor((current?.progress?.done ?? 0) / 50)}`;
    },
    () => {
      if (!primed) return;

      const current = status();
      const changed = current !== lastStatus;

      lastStatus = current;

      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }

      // A new phase reads new rows; streaming progress within one phase is
      // coalesced so a burst of matches is one request, not fifty.
      if (changed) {
        void loadItems();

        return;
      }

      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void loadItems();
      }, 400);
    },
  );

  // A terminal socket event carries the outcome; the row still owns the
  // result, its finish time and `result_seen`. Reading the row again and
  // marking it seen is what clears the Library badge.
  let markedSeen = false;

  createEffect(
    () => status(),
    (current) => {
      if (!isTerminal(current)) return;

      if (record()?.status !== current) void loadJob();

      if (markedSeen) return;

      markedSeen = true;

      void transferApi
        .markSeen(id)
        .then((job) => {
          setRecord(job);
          forgetUnseen(job.id);
        })
        .catch(() => {
          // A failed mark only leaves the badge up; the page still works.
          markedSeen = false;
        });
    },
  );

  onCleanup(() => {
    disposed = true;

    if (refreshTimer !== null) clearTimeout(refreshTimer);

    for (const timer of collapseTimers) window.clearTimeout(timer);

    collapseTimers.clear();
    subscription()?.close();
  });

  /** Collapse animations still running; a teardown must not leave one behind. */
  const collapseTimers = new Set<number>();
  let disposed = false;

  /**
   * Applies a decision after the row has visibly left.
   *
   * The row stays in the list for one collapse-out animation, then the
   * decision lands and focus moves on; reduced motion applies it at once.
   */
  const resolve = (row: ReviewRow, apply: () => void) => {
    if (resolving().has(row.itemKey) || prefersReducedMotion()) {
      apply();
      focusNextRow();

      return;
    }

    setResolving((current) => new Set(current).add(row.itemKey));

    const timer = window.setTimeout(() => {
      collapseTimers.delete(timer);

      if (disposed) return;

      setResolving((current) => {
        const next = new Set(current);

        next.delete(row.itemKey);

        return next;
      });

      // The decision removes the row; the rows below slide up into its
      // place with a transform rather than jumping (DESIGN.md -> Motion).
      flipRows(
        document.querySelector<HTMLElement>("[data-review-list]"),
        apply,
        180,
      );
      focusNextRow();
    }, 180);

    collapseTimers.add(timer);
  };

  const accept = (row: ReviewRow, chosen: string) => {
    resolve(row, () =>
      setDecisions((current) =>
        new Map(current).set(row.itemKey, { kind: "accept", id: chosen }),
      ),
    );
  };

  const skip = (row: ReviewRow) => {
    resolve(row, () =>
      setDecisions((current) => new Map(current).set(row.itemKey, { kind: "skip" })),
    );
  };

  const choose = (row: ReviewRow, track: TrackRef) => {
    const decision: Decision = { kind: "manual", track };

    resolve(row, () =>
      setDecisions((current) => new Map(current).set(row.itemKey, decision)),
    );
  };

  const rowsByTab = () => {
    switch (tab()) {
      case "review":
        return visibleReview();
      case "missing":
        return visibleMissing();
      case "matched":
        return matchedRows();
    }
  };

  const keyboard = (row: ReviewRow) => (event: KeyboardEvent) => {
    // A control inside the row keeps its own keys: Enter there is a press.
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("button, a, input, summary, textarea, select") !== null
    ) {
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveRowFocus(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (row.chosen !== null) accept(row, row.chosen.id);
    } else if (event.key.toLowerCase() === "s") {
      event.preventDefault();
      skip(row);
    }
  };

  const moveRowFocus = (delta: number) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-review-row]"));
    const active = globalThis.document.activeElement;
    const index = active === null ? -1 : rows.indexOf(active as HTMLElement);
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + delta))];

    setRowFocus(Math.max(0, index + delta));
    next?.focus();
  };

  const submitReview = async () => {
    const submission = reviewSubmission(toDecide(), decisions());

    if (submission === null) {
      setActionError("Every row needs a decision before the transfer can continue.");

      return;
    }

    setSubmitting(true);
    setActionError(null);

    try {
      setRecord(await transferApi.review(id, submission));
      setDecisions(new Map());
      toast("Review sent", { description: "We're adding your tracks now. You can close this tab." });
      void loadItems();
    } catch (error) {
      setActionError(apiFailureMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  const cancel = async () => {
    setCancelOpen(false);

    try {
      setRecord(await transferApi.cancel(id));
      toast("Transfer cancelled", {
        description: "Playlists already written are left as they are.",
      });
      void loadJob();
    } catch (error) {
      setActionError(apiFailureMessage(error));
    }
  };

  const retry = async () => {
    const stored = jobParams();

    if (stored === null) return;

    setRetrying(true);
    setActionError(null);

    try {
      const { retry: ignored, ...rest } = stored;
      void ignored;

      const next = await transferApi.create({ ...rest, retryOf: id });

      window.location.assign(`/library/jobs/${next.id}`);
    } catch (error) {
      setActionError(apiFailureMessage(error));
    } finally {
      setRetrying(false);
    }
  };

  const finished = () => isTerminal(status());

  return (
    <main class="page-enter flex min-h-[calc(100dvh-56px)] flex-col md:min-h-0">
      <div class="mx-auto w-full max-w-[1440px] flex-1 px-page pt-5 md:pt-8">
        <nav aria-label="Breadcrumb" class="hidden items-center gap-2 text-small text-mute md:flex">
          <a href="/library" class="no-underline transition-colors hover:text-ink">
            Library
          </a>
          <span aria-hidden="true">›</span>
          <a href="/library" class="no-underline transition-colors hover:text-ink">
            Transfers
          </a>
          <span aria-hidden="true">›</span>
          <span class="text-ink">{shortJobId(id)}</span>
        </nav>

        <a
          href="/library"
          class="touch-target -ml-2 inline-flex items-center gap-2 px-2 text-small text-mute no-underline md:hidden"
        >
          ← Transfer
        </a>

        <Show when={snapshot() ?? record()}>
          <div class="mt-4 flex flex-wrap items-start justify-between gap-4 md:mt-6">
            <div class="min-w-0">
              <h1 class="flex flex-wrap items-baseline gap-3 text-h2 text-ink">
                {status() === "succeeded"
                  ? "Transfer complete"
                  : status() === "failed"
                    ? "Transfer stopped"
                    : status() === "cancelled"
                      ? "Transfer cancelled"
                      : status() === "needs_review"
                        ? "Review matches"
                        : title()}
                <StatusChip
                  status={status()}
                  label={
                    status() === "needs_review" && remaining() > 0
                      ? `${remaining()} left`
                      : undefined
                  }
                />
              </h1>
              <p class="mt-1 text-small text-mute">
                {shortJobId(id)} · {status() === "running" || status() === "queued"
                  ? `Started ${relativeLabel(record()?.createdAt ?? Date.now())}`
                  : record()?.finishedAt
                    ? `Finished ${relativeLabel(record()?.finishedAt ?? Date.now())}`
                    : `Updated ${relativeLabel(record()?.updatedAt ?? Date.now())}`}
              </p>
            </div>

            <div class="flex items-center gap-3">
              <Show
                when={!finished()}
                fallback={
                  <a href="/library" class="text-small text-mute no-underline hover:text-ink">
                    ← Back to library
                  </a>
                }
              >
                <Dialog open={cancelOpen()} onOpenChange={setCancelOpen}>
                  <DialogTrigger
                    variant="ghost"
                    size="sm"
                    class="max-md:px-0"
                  >
                    Cancel transfer
                  </DialogTrigger>
                  <DialogContent
                    title="Cancel this transfer?"
                    description="Anything already written stays as it is. Nothing else is written."
                    footer={
                      <>
                        <DialogClose>Keep going</DialogClose>
                        <Button variant="danger" onClick={() => void cancel()}>
                          Cancel the transfer
                        </Button>
                      </>
                    }
                  >
                    <p class="text-small text-mute">
                      You can start a new transfer later.
                    </p>
                  </DialogContent>
                </Dialog>
              </Show>
            </div>
          </div>
        </Show>

        <Show when={snapshot() === null ? loadError() : null}>
          {(message) => (
            <LoadFailure
              class="mt-6"
              title="Couldn't load this transfer"
              message={message()}
              onRetry={async () => {
                await Promise.all([loadJob(), loadItems()]);
              }}
            >
              <a href="/library" class="no-underline hover:underline">
                Back to library
              </a>
            </LoadFailure>
          )}
        </Show>

        {/* A failed action banner under a failed first read would repeat the
            same problem twice; the card above already owns the retry. */}
        <Show when={!loadError()}>
          <Show when={actionError()}>
            {(message) => (
              <p class="mt-6 rounded-tile bg-down-bg px-4 py-3 text-small text-down" role="alert">
                {message()}
              </p>
            )}
          </Show>
        </Show>

        <Show
          when={snapshot()}
          fallback={
            <Show when={loadError() === null}>
              <div class="mt-8 grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
                <Skeleton class="h-64 w-full" />
                <Skeleton class="h-48 w-full" />
              </div>
            </Show>
          }
        >
          {(current) => (
          <div class="mt-6 md:mt-8">
            <Switch>
              <Match when={status() === "needs_review"}>
                <ReviewView
                  rows={rowsByTab()}
                  reviewCount={visibleReview().length}
                  missingCount={missingCount(visibleMissing())}
                  matchedTotal={matchedTotal()}
                  tab={tab()}
                  onTab={setTab}
                  target={target()}
                  remaining={remaining()}
                  decidedTotal={reviewRows().length + missingRows().length}
                  canAcceptAll={acceptableCount(toDecide()) > 0}
                  canSkipMissing={missingCount(toDecide()) > 0}
                  submitting={submitting()}
                  rowFocus={rowFocus()}
                  resolving={resolving()}
                  onAccept={accept}
                  onSkip={skip}
                  onChoose={choose}
                  onAcceptAll={() =>
                    setDecisions((current) => acceptAllSuggestions(toDecide(), current))
                  }
                  onSkipAll={() => setDecisions((current) => skipAllMissing(toDecide(), current))}
                  onSubmit={() => void submitReview()}
                  keyboard={keyboard}
                />
              </Match>

              <Match when={status() === "succeeded"}>
                <ResultsView
                  result={result()}
                  target={target()}
                  downloadName={reportFileName(id)}
                  finishedAt={record()?.finishedAt ?? null}
                  retrying={retrying()}
                  onRetry={() => void retry()}
                  fallback={{
                    written: written(),
                    skipped: skippedItems(),
                    failed: failedItems(),
                  }}
                />
              </Match>

              <Match when={status() === "failed" || status() === "cancelled"}>
                <FailedView
                  status={status()}
                  error={snapshot()?.failed?.error ?? record()?.error ?? null}
                  phases={phases() ?? []}
                  counts={{ written: written(), failed: failedItems(), skipped: skippedItems() }}
                  result={result()}
                  retrying={retrying()}
                  onRetry={() => void retry()}
                />
              </Match>

              <Match when={!finished()}>
                <ProgressView
                  snapshot={current()}
                  target={target()}
                  recent={recent()}
                  phases={phases() ?? []}
                  counts={counts()}
                  percent={percent()}
                  startedAt={record()?.createdAt ?? null}
                />
              </Match>
            </Switch>
          </div>
          )}
        </Show>
      </div>
    </main>
  );
}

/* --------------------------------------------------------------- progress */

function ProgressView(props: {
  snapshot: JobSnapshot;
  target: ServiceId | null;
  recent: readonly JobItem[];
  phases: ReturnType<typeof transferPhases>;
  counts: ReturnType<typeof transferCounts> | null;
  percent: number | null;
  startedAt: number | null;
}) {
  const steps = () => phaseSteps(props.phases);
  const position = () => transferPhases(props.snapshot).findIndex((phase) => phase.state === "active");
  const quota = () => props.snapshot.quotaWait;
  const left = () =>
    props.snapshot.progress === null
      ? 0
      : Math.max(0, props.snapshot.progress.total - props.snapshot.progress.done);

  return (
    <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="min-w-0 space-y-gap">
        <section class="rounded-tile bg-surface p-pad" aria-labelledby="job-progress">
          <StepSegments
            steps={steps()}
            caption={
              <>
                {/* Only the phase name fades; the percentage updates in place,
                    so a matching run does not blink once a second. */}
                <Show keyed when={props.snapshot.phase ?? "starting"}>
                  {(phase) => <span class="fade-in">{phase.toUpperCase()}</span>}
                </Show>
                <Show when={props.percent !== null}>
                  {` · ${props.percent}%`}
                </Show>
              </>
            }
            class="md:hidden"
          />
          <h2 id="job-progress" class="sr-only">
            Transfer progress
          </h2>
          <Stepper steps={steps()} label="Transfer phases" class="hidden md:flex" />

          <div class="mt-5 flex items-end justify-between gap-4">
            <div class="min-w-0">
              <p class="text-[1.75rem] font-bold leading-tight tracking-[-0.03em] text-ink md:text-[2.125rem]">
                {progressHeadline(props.snapshot)}
              </p>
              <p class="mt-1 text-small text-mute">{progressDetail(props.snapshot, props.target)}</p>
            </div>
            <p class="shrink-0 text-tile-value text-ink">{props.percent ?? 0}%</p>
          </div>

          <ProgressBar
            value={props.percent}
            tone="cobalt"
            label="Transfer progress"
            class="mt-4"
          />

          <div class="mt-4 grid grid-cols-3 gap-2">
            <Counter label="Matched" value={props.counts?.matched ?? null} tone="up" />
            <Counter label="Needs review" value={props.counts?.review ?? null} tone="quiet" />
            <Counter label="Not found" value={props.counts?.missing ?? null} tone="down" />
          </div>

          <Show when={props.snapshot.status === "waiting_quota" && quota()}>
            {(wait) => (
              <div class="mt-4 flex items-start gap-3 rounded-tile bg-butter px-4 py-3 text-ink">
                <WarnIcon class="mt-0.5 size-4" />
                <p class="text-small">
                  <span class="font-semibold">YouTube's daily limit reached. </span>
                  Continues at {resumeLabel(wait().resumesAtMs)} your time,{" "}
                  {timeUntilLabel(wait().resumesAtMs)}. Nothing to do — we pick it up
                  automatically.
                </p>
              </div>
            )}
          </Show>

          <Show when={props.snapshot.status !== "waiting_quota"}>
            {/* The sidebar repeats this on desktop; only the phone needs it in
                the progress card. */}
            <p class="mt-4 rounded-tile bg-prev px-4 py-3 text-small text-mute lg:hidden">
              You can close this tab. The transfer keeps running, and the results
              will be here when you come back.
            </p>
          </Show>
        </section>

        <section class="rounded-tile bg-surface" aria-labelledby="job-recent">
          <header class="flex items-center justify-between gap-4 px-pad pb-2 pt-pad">
            <h2 id="job-recent" class="text-card-title font-semibold text-ink">
              {position() >= 3 ? "Last matched" : "Recent matches"}
            </h2>
            <p class="text-small text-mute">Streaming in</p>
          </header>
          <Show
            when={props.recent.length > 0}
            fallback={
              <p class="border-t border-line px-pad py-6 text-small text-mute">
                Matches appear here as they come in.
              </p>
            }
          >
            <ul data-recent-list class="divide-y divide-line border-t border-line">
              <For each={props.recent}>
                {(item, index) => {
                  const row = reviewRow(item);

                  return row === null ? null : (
                    <li
                      data-row-key={item.itemKey}
                      class="enter px-pad py-3"
                      style={staggerStyle(Math.min(index(), 4))}
                    >
                      <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
                        <TrackLine track={row.source} />
                        <span class="hidden text-mute md:block" aria-hidden="true">
                          →
                        </span>
                        <TrackLine
                          track={row.chosen}
                          sub={row.chosen === null ? "No match yet" : serviceLabel(row.chosen.service)}
                          class="hidden md:flex"
                        />
                        <Show when={row.chosen !== null && row.source !== null}>
                          <ConfidenceChip
                            percent={confidencePercent(
                              row.source as TrackRef,
                              row.chosen as TrackRef,
                            )}
                            class="col-start-2 row-start-1 justify-self-end md:col-start-4"
                          />
                        </Show>
                      </div>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
        </section>
      </div>

      <aside class="min-w-0 space-y-gap">
        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">While you wait</h2>
          <p class="mt-2 text-small text-mute">
            You can close this tab. The transfer keeps running, and the results
            will be here when you come back.
          </p>
          <dl class="mt-3 space-y-2 border-t border-line pt-3 text-small">
            <div class="flex items-baseline justify-between gap-3">
              <dt class="text-mute">Started</dt>
              <dd class="text-ink">
                {props.startedAt === null ? "—" : relativeLabel(props.startedAt)}
              </dd>
            </div>
            <div class="flex items-baseline justify-between gap-3">
              <dt class="text-mute">Left to write</dt>
              <dd class="font-mono text-mono-data text-ink">
                {left().toLocaleString("en-GB")} tracks
              </dd>
            </div>
            <div class="flex items-baseline justify-between gap-3">
              <dt class="text-mute">Target</dt>
              <dd class="text-ink">{props.target === null ? "—" : serviceLabel(props.target)}</dd>
            </div>
          </dl>
        </section>

        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">Phases</h2>
          <div class="mt-3">
            <PhaseList phases={props.phases} />
          </div>
        </section>
      </aside>
    </div>
  );
}

function Counter(props: {
  label: string;
  value: number | null;
  tone: "up" | "down" | "quiet";
}) {
  const [display, setDisplay] = createSignal(0);

  // The number ticks to its new value; `tween` jumps for reduced motion.
  createEffect(
    () => props.value,
    (next) => {
      if (next === null) return;

      return tween(display(), next, setDisplay, 300);
    },
  );

  const look =
    props.tone === "up"
      ? "bg-up-bg text-up"
      : props.tone === "down"
        ? "bg-down-bg text-down"
        : "bg-prev text-ink";

  return (
    <div class={`rounded-control px-3 py-2 ${look}`}>
      <p class="text-[0.6875rem] leading-tight">{props.label}</p>
      <p class="font-mono text-[1.25rem] font-bold leading-tight">
        {props.value === null
          ? "—"
          : Math.round(display()).toLocaleString("en-GB")}
      </p>
    </div>
  );
}

/**
 * The outcome tiles, springing in together.
 *
 * DESIGN.md asks for a spring on the summary; reduced motion shows them at
 * once, which `springIn` handles.
 */
function ResultTiles(props: { children: JSX.Element }) {
  let grid: HTMLDivElement | undefined;

  onSettled(() => {
    if (grid === undefined) return;

    springIn(Array.from(grid.children) as HTMLElement[]);
  });

  return (
    <div
      ref={grid}
      class="grid grid-cols-3 gap-2 md:gap-gap"
    >
      {props.children}
    </div>
  );
}

/* ----------------------------------------------------------------- review */

function ReviewView(props: {
  rows: readonly ReviewRow[];
  reviewCount: number;
  missingCount: number;
  matchedTotal: number;
  tab: "review" | "missing" | "matched";
  onTab: (tab: "review" | "missing" | "matched") => void;
  target: ServiceId | null;
  remaining: number;
  decidedTotal: number;
  canAcceptAll: boolean;
  canSkipMissing: boolean;
  submitting: boolean;
  rowFocus: number;
  resolving: ReadonlySet<string>;
  onAccept: (row: ReviewRow, id: string) => void;
  onSkip: (row: ReviewRow) => void;
  onChoose: (row: ReviewRow, track: TrackRef) => void;
  onAcceptAll: () => void;
  onSkipAll: () => void;
  onSubmit: () => void;
  keyboard: (row: ReviewRow) => (event: KeyboardEvent) => void;
}) {
  const pending = () => props.tab !== "matched";

  return (
    <>
      <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
        <section class="min-w-0 rounded-tile bg-surface">
          <Tabs value={props.tab} onValueChange={(value) => props.onTab(value as typeof props.tab)}>
            <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-pad py-2">
              <TabsList aria-label="Review categories" class="min-w-0">
                <TabsTab value="review">
                  <span class="whitespace-nowrap text-small md:text-body">
                    Needs review{" "}
                    <span class="font-mono text-mono-data text-mute">{props.reviewCount}</span>
                  </span>
                </TabsTab>
                <TabsTab value="missing">
                  <span class="whitespace-nowrap text-small md:text-body">
                    Not found{" "}
                    <span class="font-mono text-mono-data text-mute">{props.missingCount}</span>
                  </span>
                </TabsTab>
                <TabsTab value="matched">
                  <span class="whitespace-nowrap text-small md:text-body">
                    Matched{" "}
                    <span class="font-mono text-mono-data text-mute">{props.matchedTotal}</span>
                  </span>
                </TabsTab>
              </TabsList>
              <p class="text-small text-mute">Lowest confidence first</p>
            </div>

            <For each={["review", "missing", "matched"] as const}>
              {(value) => (
                <TabsPanel value={value}>
                  <Show
                    when={props.rows.length > 0}
                    fallback={
                      <p class="px-pad py-8 text-center text-small text-mute">
                        {value === "matched"
                          ? "Nothing matched yet."
                          : "Nothing left here. Every row has a decision."}
                      </p>
                    }
                  >
                    <ul data-review-list>
                      <For each={props.rows}>
                        {(row, index) => (
                          <ReviewRowCard
                            row={row}
                            focused={index() === props.rowFocus}
                            resolving={props.resolving.has(row.itemKey)}
                            onAccept={() => {
                              if (row.chosen !== null) props.onAccept(row, row.chosen.id);
                            }}
                            onSkip={() => props.onSkip(row)}
                            onKeyDown={pending() ? props.keyboard(row) : () => undefined}
                          >
                            <div class="min-w-0 rounded-control bg-prev/60 p-2.5">
                              <div class="flex items-center gap-2.5">
                                <TrackLine
                                  track={row.chosen}
                                  sub={
                                    row.chosen === null
                                      ? "No match yet"
                                      : (row.chosen.album ?? serviceLabel(row.chosen.service))
                                  }
                                  class="min-w-0 flex-1"
                                />
                                <Show when={row.chosen !== null && row.source !== null}>
                                  <ConfidenceChip
                                    percent={confidencePercent(
                                      row.source as TrackRef,
                                      row.chosen as TrackRef,
                                    )}
                                  />
                                </Show>
                                <Show when={pending()}>
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={row.chosen === null}
                                    onClick={() => {
                                      if (row.chosen !== null) props.onAccept(row, row.chosen.id);
                                    }}
                                    class="max-md:hidden"
                                  >
                                    Accept
                                  </Button>
                                  <MoreOptions
                                    row={row}
                                    target={props.target}
                                    onChoose={(track) => props.onChoose(row, track)}
                                    onSkip={() => props.onSkip(row)}
                                  />
                                </Show>
                              </div>
                            </div>
                          </ReviewRowCard>
                        )}
                      </For>
                    </ul>
                  </Show>
                </TabsPanel>
              )}
            </For>
          </Tabs>
        </section>

        <aside class="min-w-0 space-y-gap">
          <section class="rounded-tile bg-surface p-pad">
            <h2 class="text-card-title font-semibold text-ink">Bulk actions</h2>
            <div class="mt-3 space-y-2">
              <Button
                variant="secondary"
                class="w-full"
                onClick={props.onAcceptAll}
                disabled={!props.canAcceptAll}
              >
                Accept all suggestions
              </Button>
              <Button
                variant="secondary"
                class="w-full"
                onClick={props.onSkipAll}
                disabled={!props.canSkipMissing}
              >
                Skip all not found
              </Button>
            </div>
            <p class="mt-2 text-small text-mute">
              These only change rows you haven't decided yet.
            </p>
          </section>

          <section class="rounded-tile bg-surface p-pad">
            <h2 class="text-card-title font-semibold text-ink">Keyboard</h2>
            <dl class="mt-2 space-y-2 text-small">
              <div class="flex items-baseline justify-between gap-3">
                <dt class="font-mono text-mono-data text-mute">↑ ↓</dt>
                <dd class="text-ink">Move between rows</dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="font-mono text-mono-data text-mute">Enter</dt>
                <dd class="text-ink">Accept the suggestion</dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="font-mono text-mono-data text-mute">S</dt>
                <dd class="text-ink">Skip this track</dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="font-mono text-mono-data text-mute">Esc</dt>
                <dd class="text-ink">Close more options</dd>
              </div>
            </dl>
          </section>

          <section class="rounded-tile bg-surface p-pad">
            <h2 class="text-card-title font-semibold text-ink">Why this is unsure</h2>
            <p class="mt-2 text-small text-mute">
              Confidence compares the title, artist, duration and album. A live
              version, remaster or different release of the same song can score
              close enough that we ask you to check.
            </p>
          </section>
        </aside>
      </div>

      <div class="sticky bottom-0 z-20 mt-6 border-t border-line bg-paper/95 pb-[var(--safe-bottom)] backdrop-blur-sm">
        <div class="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-3 px-page py-3">
          <div class="min-w-0">
            <p class="text-body font-semibold text-ink">
              {props.remaining} left to review
            </p>
            <p class="text-small text-mute">Accepting a row moves to the next one.</p>
          </div>
          <div class="flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={props.onSkipAll}
              disabled={!props.canSkipMissing}
              class="max-md:hidden"
            >
              Skip all not found
            </Button>
            <Button
              variant="primary"
              onClick={props.onSubmit}
              disabled={props.remaining > 0}
              loading={props.submitting}
              class="max-md:flex-1"
            >
              Continue transfer
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- results */

function ResultsView(props: {
  result: ReturnType<typeof decodeTransferResult>;
  target: ServiceId | null;
  downloadName: string;
  finishedAt: number | null;
  retrying: boolean;
  onRetry: () => void;
  fallback: { written: number; skipped: number; failed: number };
}) {
  const totals = () => ({
    added: props.result?.added ?? props.fallback.written,
    skipped: props.result?.skipped ?? props.fallback.skipped,
    failed: props.result?.failed ?? props.fallback.failed,
  });

  const rows = () => props.result?.items ?? [];
  const playlists = () => rows().filter((item) => item.kind === "playlist").length;
  const failedPlaylists = () =>
    rows().filter((item) => item.failed.length > 0).length;
  const tracks = () => totals().added + totals().skipped + totals().failed;
  const reportUrl = () => props.result?.reportUrl ?? null;
  const canRetry = () => totals().failed > 0;
  /*
   * The report is written under the backups/ lifecycle, which deletes after
   * 24 hours. Expire the link an hour early so nobody presses a download that
   * ends in a 404; the hourly job that sweeps the objects cannot be relied on
   * to run at exactly the same minute as the link.
   */
  const reportExpired = () =>
    props.finishedAt !== null &&
    Date.now() - props.finishedAt > 23 * 60 * 60 * 1000;

  return (
    <div class="space-y-gap">
      <p class="text-body text-mute">
        {props.target === null ? "The transfer" : serviceLabel(props.target)} ·{" "}
        {props.finishedAt === null ? "finished" : `finished ${relativeLabel(props.finishedAt)}`}.{" "}
        {playlists().toLocaleString("en-GB")} playlists, {tracks().toLocaleString("en-GB")} tracks.
      </p>

      <ResultTiles>
        <Tile
          compact
          tone="cobalt"
          label="Added"
          value={totals().added.toLocaleString("en-GB")}
          sub={`of ${tracks().toLocaleString("en-GB")} tracks`}
        />
        <Tile
          compact
          tone="butter"
          label="Skipped"
          value={totals().skipped.toLocaleString("en-GB")}
          sub="not found or already there"
        />
        <Tile
          compact
          tone="coral"
          label="Failed"
          value={totals().failed.toLocaleString("en-GB")}
          sub={`in ${failedPlaylists().toLocaleString("en-GB")} playlist${failedPlaylists() === 1 ? "" : "s"}`}
        />
      </ResultTiles>

      <section class="rounded-tile bg-surface" aria-labelledby="job-results">
        <header class="flex items-center justify-between gap-4 px-pad pb-2 pt-pad">
          <h2 id="job-results" class="text-card-title font-semibold text-ink">
            Playlists
          </h2>
          <Show when={reportUrl()}>
            {(href) => (
              <Show
                when={!reportExpired()}
                fallback={<span class="text-small text-mute">Report expired</span>}
              >
                <a
                  href={href()}
                  download={props.downloadName}
                  class="text-small font-medium text-cobalt no-underline"
                >
                  Download report
                </a>
              </Show>
            )}
          </Show>
        </header>

        <Show
          when={rows().length > 0}
          fallback={
            <p class="border-t border-line px-pad py-6 text-small text-mute">
              The result list is not available for this job.
            </p>
          }
        >
          <ul class="divide-y divide-line border-t border-line">
            <For each={rows()}>
              {(item) => {
                const total = item.added + item.skipped + item.failed.length;
                const partial = item.failed.length > 0;

                return (
                  <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-pad py-3">
                    <span class="w-full min-w-0 truncate text-body text-ink md:w-auto md:flex-1">
                      {item.name}
                    </span>
                    <span
                      class={`inline-flex items-center rounded-pill px-1.5 py-0.5 font-mono text-mono-data ${partial ? "bg-down-bg text-down" : "bg-up-bg text-up"}`}
                    >
                      {item.added} of {total}
                    </span>
                    <Show when={item.url}>
                      {(url) => (
                        <a
                          href={url()}
                          target="_blank"
                          rel="noreferrer"
                          class="text-small font-medium text-cobalt no-underline"
                        >
                          Open in {props.target === null ? "the service" : serviceLabel(props.target)}
                        </a>
                      )}
                    </Show>
                    <Show when={partial}>
                      <span class="text-small text-down">Retry {item.failed.length}</span>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
      </section>

      <div class="flex flex-wrap items-center gap-3">
        {/* The header already says the report expired; a second copy beside
            the retry button would only repeat it. */}
        <Show when={reportUrl()}>
          {(href) => (
            <Show when={!reportExpired()}>
              <a
                href={href()}
                download={props.downloadName}
                class={buttonStyles("secondary", "md")}
              >
                <DownloadIcon class="size-4" />
                Download report
              </a>
            </Show>
          )}
        </Show>
        <Button
          variant="primary"
          onClick={props.onRetry}
          disabled={!canRetry()}
          loading={props.retrying}
        >
          <RetryIcon class="size-4" />
          Retry the {totals().failed} failed
        </Button>
        <p class="text-small text-mute">Nothing was changed in the playlists that finished.</p>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- failed */

function FailedView(props: {
  status: JobStatus;
  error: string | null;
  phases: ReturnType<typeof transferPhases>;
  counts: { written: number; failed: number; skipped: number };
  result: ReturnType<typeof decodeTransferResult>;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div class="space-y-gap">
      <div class="flex flex-wrap items-start justify-between gap-4 rounded-tile bg-down-bg px-4 py-4 text-down">
        <div class="flex min-w-0 items-start gap-3">
          <WarnIcon class="mt-0.5 size-4" />
          <div class="min-w-0">
            <p class="font-semibold">
              {props.status === "cancelled" ? "You cancelled this transfer" : "The transfer stopped"}
            </p>
            <p class="mt-1 text-small">
              {props.status === "cancelled"
                ? "Tracks already added stay where they are. Nothing else was written."
                : (props.error ?? "It ended before it finished. Tracks already added stay where they are.")}
            </p>
          </div>
        </div>
        <Show when={props.result && props.result.failed > 0}>
          <Button variant="primary" onClick={props.onRetry} loading={props.retrying}>
            <RetryIcon class="size-4" />
            Retry the failed rows
          </Button>
        </Show>
      </div>

      <ResultTiles>
        <Tile
          compact
          tone="cobalt"
          label="Written"
          value={props.result?.added.toLocaleString("en-GB") ?? props.counts.written.toLocaleString("en-GB")}
          sub="before the stop"
        />
        <Tile
          compact
          tone="butter"
          label="Skipped"
          value={props.result?.skipped.toLocaleString("en-GB") ?? props.counts.skipped.toLocaleString("en-GB")}
          sub="not found or already there"
        />
        <Tile
          compact
          tone="coral"
          label="Failed"
          value={props.result?.failed.toLocaleString("en-GB") ?? props.counts.failed.toLocaleString("en-GB")}
          sub="not added"
        />
      </ResultTiles>

      <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">Where it stopped</h2>
          <div class="mt-3">
            <PhaseList phases={props.phases} />
          </div>
        </section>
        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">What now</h2>
          <p class="mt-2 text-small text-mute">
            Tracks already added are still in your library, and nothing was
            removed. Start a new transfer to move the rest.
          </p>
          <a href="/library/transfer" class={buttonStyles("secondary", "md", "mt-3 w-full")}>
            Start a transfer
          </a>
        </section>
      </div>
    </div>
  );
}
