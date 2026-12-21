import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type {
  ListeningInsights,
  ServiceId,
  StatsRange,
  WeeklyHistory,
  WeeklyInsights,
} from "~/api";
import { capture, syncCompletedProperties } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import {
  fetchNowPlaying,
  nowPlaying,
  updateNowPlaying,
} from "~/client/nowPlaying";
import { useSession } from "~/client/session";
import { DailyChart } from "~/components/DailyChart";
import { HeadlineSentence } from "~/components/HeadlineSentence";
import { HourChart } from "~/components/HourChart";
import { KpiTiles } from "~/components/KpiTiles";
import { LoadFailure } from "~/components/LoadFailure";
import { NowPlayingCard } from "~/components/NowPlayingCard";
import { OverviewRangeControl } from "~/components/OverviewRangeControl";
import { OverviewSkeleton, TileSkeletonRow } from "~/components/OverviewSkeleton";
import { RefreshFailure } from "~/components/RefreshFailure";
import { OwnerShare } from "~/components/ShareMenu";
import { StatsWelcome } from "~/components/StatsWelcome";
import { TopArtistsList } from "~/components/TopArtistsList";
import { TopTracksTable } from "~/components/TopTracksTable";
import { WeekNavigator } from "~/components/WeekNavigator";
import { SampleOverview } from "~/components/landing/SampleOverview";
import {
  emptyHeadline,
  headlineFor,
  noDataHeadline,
} from "~/lib/headline";
import { historyEnableTarget } from "~/lib/history";
import {
  browserTimezoneOffset,
  formatDayShort,
  formatMonth,
  localDay,
} from "~/lib/insights";
import { enabledServices } from "~/lib/landing";
import {
  customRangeFromParams,
  firstSyncPollDelayMs,
  isoDayParam,
  overviewRangeFromParam,
  overviewSearchParams,
  peakHour,
  percentChange,
  periodPhrase,
  previousPeriodLabel,
  topArtistName,
} from "~/lib/overview";
import { storyPath } from "~/lib/story";
import { formatWeekRange } from "~/lib/weeks";
import { buttonStyles } from "~/ui/Button";
import { Tile } from "~/ui/Tile";
import { toast } from "~/ui/Toast";

/** What the page has to draw, whichever range produced it. */
interface OverviewView {
  readonly insights: ListeningInsights;
  /** The range these numbers came from, so the headline never outruns them. */
  readonly range: StatsRange;
  /** The period sentence beside the headline: "9 Nov – 8 Dec 2026". */
  readonly title: string;
  /** "compared with the previous 30 days", or null for all time. */
  readonly comparison: string | null;
}

type OverviewState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly view: OverviewView | null }
  | { readonly status: "error"; readonly message: string };

const pollIntervalMs = 15_000;

/** Date-ranged numbers refresh quietly while the page stays open. */
const dataRefreshIntervalMs = 300_000;

/** The local day a range opens on, so custom dates match the reader's day. */
const today = () => localDay(Date.now(), browserTimezoneOffset());

const rangeTitle = (insights: ListeningInsights): string => {
  const first = insights.trend[0]?.bucket;
  const last = insights.trend.at(-1)?.bucket;

  if (first === undefined || last === undefined) return "Your listening";

  if (insights.trendUnit === "month") {
    const startYear = first.slice(0, 4);
    const endYear = last.slice(0, 4);

    return startYear === endYear
      ? `${formatMonth(first)} – ${formatMonth(last)} ${endYear}`
      : `${formatMonth(first)} ${startYear} – ${formatMonth(last)} ${endYear}`;
  }

  return `${formatDayShort(first)} – ${formatDayShort(last)} ${last.slice(0, 4)}`;
};

/** A range with no plays, on an account that does have history elsewhere. */
const EmptyRange = (props: { onAllTime: () => void }) => (
  <section class="rounded-tile bg-surface p-pad">
    <h2 class="text-card-title font-semibold text-ink">Nothing in this range</h2>
    <p class="mt-2 text-body text-mute">
      You have plays, just none in these dates. Try a longer range.
    </p>
    <button
      type="button"
      class={`${buttonStyles("secondary", "md")} mt-4`}
      onClick={props.onAllTime}
    >
      See all time
    </button>
  </section>
);

const EmptyTiles = () => (
  <div class="tile-grid">
    <Tile tone="cobalt" label="Listens" value="—" sub="No plays yet" />
    <Tile tone="coral" label="Listening time" value="—" sub="No plays yet" />
    <Tile tone="lilac" label="Artists" value="—" sub="No plays yet" />
    <Tile tone="butter" label="Streak" value="—" sub="No plays yet" />
  </div>
);

/**
 * The overview at `/overview`.
 *
 * The sample is shown for `?sample=1` and for a visitor without a session, so
 * the landing page's "Explore a sample account" link opens a read-only page
 * even to someone who is already signed in. This wrapper only chooses the
 * branch; the signed-in dashboard's hooks live in their own component so the
 * two views never call different hooks in one instance.
 */
export default function OverviewPage() {
  const session = useSession();
  const [params] = useSearchParams();
  const sample = () => params.sample === "1" || !session.signedIn();

  // The sample's sign-in calls need the live service flags; until they answer
  // (or if the request fails) the documented Spotify-only default stands, the
  // same one the landing page uses.
  const [enabled, setEnabled] = createSignal<readonly ServiceId[]>(["spotify"]);

  onSettled(() => {
    if (!sample()) return;

    void api
      .config()
      .then((config) => {
        const next = enabledServices(config);

        setEnabled((current) =>
          current.length === next.length &&
          current.every((service, index) => service === next[index])
            ? current
            : next,
        );
      })
      .catch(() => {
        // The default is the documented pre-launch answer.
      });
  });

  return (
    <Show when={sample()} fallback={<SignedInOverview />}>
      <SampleOverview enabled={enabled()} />
    </Show>
  );
}

/**
 * The signed-in home (T29): a generated sentence, four KPI tiles, the daily
 * and hourly charts, and the top lists — all over one merged, deduped history.
 *
 * The data is fetched after hydration rather than server-rendered: the session
 * is already in the HTML, so the shell never flashes the landing page, and the
 * stats request keeps its cookie through the same origin. A range change keeps
 * the last numbers on screen and retargets them rather than blanking the page.
 *
 * Every range input lives in the URL, so a shared link, a reload, and the
 * browser's back button all restore the same window. The loader never writes
 * the query string; only a person's controls do.
 */
function SignedInOverview() {
  const navigate = useNavigate();
  const session = useSession();
  const [params, setParams] = useSearchParams();

  const range = () => overviewRangeFromParam(params.range);
  const custom = createMemo(() =>
    customRangeFromParams(params.from, params.to, today()),
  );
  const customFrom = () => custom().from;
  const customTo = () => custom().to;
  const requestedWeek = () => isoDayParam(params.week);

  const [weeks, setWeeks] = createSignal<WeeklyHistory["weeks"]>([]);
  const [state, setState] = createSignal<OverviewState>({ status: "loading" });
  const [refreshing, setRefreshing] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  const [refreshError, setRefreshError] = createSignal<string | null>(null);
  const [reload, setReload] = createSignal(0);
  /**
   * Whether the account has any plays at all. A range can be empty while the
   * account is not, so the empty copy needs the account-level answer. `null`
   * means it has not been checked yet.
   */
  const [everPlayed, setEverPlayed] = createSignal<boolean | null>(null);

  const historyOn = () => {
    const current = session.state();

    return (
      current.status === "signed-in" &&
      current.data.identities.some((identity) => identity.historySync === "on")
    );
  };

  /** The connection the first-run card may switch on, if there is one. */
  const historyTarget = () => {
    const current = session.state();

    return current.status === "signed-in"
      ? historyEnableTarget(
          current.data.identities,
          (service) =>
            current.data.flags.services[service]?.capabilities.history.api ??
            "none",
        )
      : null;
  };

  /**
   * Turns history on from the first-run card. It is the same switch as
   * Connections: the API records the consent, the session snapshot follows,
   * and the event makes the step measurable.
   */
  const enableHistory = async () => {
    const target = historyTarget();

    if (target === null) {
      throw new Error("No connected service can record history.");
    }

    try {
      const updated = await api.setConnectionSync(target.id, "on");
      const current = session.state();

      if (current.status === "signed-in") {
        session.set({
          ...current.data,
          identities: current.data.identities.map((identity) =>
            identity.id === target.id
              ? {
                  ...identity,
                  historySync: updated.identity.historySync,
                  historyConsentedAt: updated.identity.historyConsentedAt,
                }
              : identity,
          ),
        });
      }

      capture("history_sync_changed", {
        service: target.service,
        enabled: true,
      });
      restartSyncPoll();
    } catch (cause) {
      throw new Error(apiFailureMessage(cause), { cause });
    }
  };

  const view = () => {
    const current = state();

    return current.status === "ready" ? current.view : null;
  };

  const insights = () => view()?.insights ?? null;
  const empty = () => (insights()?.totals.listens ?? 0) === 0;

  /** Nothing has ever been recorded, so this is the page's first-run state. */
  const nothingYet = () => empty() && everPlayed() !== true;

  /**
   * The week the URL asks for, or the newest one. An absent `week` is the
   * default rather than a missing value, so a fresh `?range=7d` opens on the
   * current week and stays a clean link.
   */
  const weekStart = () => {
    const requested = requestedWeek();

    if (
      requested !== undefined &&
      weeks().some((week) => week.weekStart === requested)
    ) {
      return requested;
    }

    return weeks()[0]?.weekStart ?? null;
  };

  const weekIndex = () =>
    weeks().findIndex((week) => week.weekStart === weekStart());

  const olderWeek = () =>
    weekIndex() < 0 ? undefined : weeks()[weekIndex() + 1]?.weekStart;

  const newerWeek = () => (weekIndex() > 0 ? weeks()[weekIndex() - 1]?.weekStart : undefined);

  const headline = () => {
    const current = insights();

    if (current === null) {
      return emptyHeadline(false, historyOn()) ?? noDataHeadline;
    }

    if (current.totals.listens === 0) {
      return nothingYet()
        ? (emptyHeadline(false, historyOn()) ?? noDataHeadline)
        : `No plays ${periodPhrase(view()?.range ?? range())}.`;
    }

    return headlineFor({
      listeningMs: current.totals.listeningMs,
      range: view()?.range ?? range(),
      topArtist: topArtistName(current.topArtists),
      peakHour: peakHour(current.hours),
      listens: current.totals.listens,
      change: percentChange(current.totals.listens, current.previous?.listens),
    });
  };

  const meta = () => {
    const current = view();

    if (current === null) {
      return historyOn()
        ? "History is on. Your plays appear here after the next sync."
        : "Connect a service and turn on history to see your numbers.";
    }

    if (nothingYet()) {
      return historyOn()
        ? "History is on. Your plays appear here after the next sync."
        : "Turn on history in Connections to start recording plays. You can turn it off any time.";
    }

    if (current.insights.totals.listens === 0) return current.title;

    return current.comparison === null
      ? current.title
      : `${current.title}, ${current.comparison}`;
  };

  /**
   * The same line for a phone: the year and the long comparison are the first
   * things that make it wrap, and both are inferable from the range control.
   */
  const mobileMeta = () => {
    const current = view();

    if (current === null || nothingYet() || current.insights.totals.listens === 0) {
      return meta();
    }

    const title = current.title.replace(/,? \d{4}$/, "");
    const comparison = current.comparison?.replace(
      "compared with the previous",
      "vs previous",
    );

    return comparison === null || comparison === undefined
      ? title
      : `${title} · ${comparison}`;
  };

  let lastLoadedAt = 0;

  const load = async (silent = false) => {
    const generation = ++loadGeneration;
    lastLoadedAt = Date.now();
    // Captured once: a signal read after an await could already describe the
    // next request, and the response must be labelled with the range it asked.
    const selected = range();
    const from = customFrom();
    const to = customTo();
    const preferredWeek = requestedWeek();

    // A retry keeps its notice on screen so the button can show that the
    // request is running; any other load has nothing to say yet.
    if (!retrying()) setRefreshError(null);

    if (state().status !== "ready") setState({ status: "loading" });
    else if (!silent) setRefreshing(true);

    try {
      let next: OverviewView | null;

      if (selected === "7d") {
        let available = weeks();

        if (available.length === 0) {
          available = (await api.weeks({ limit: 24 })).weeks;
          if (generation !== loadGeneration) return;
          setWeeks(available);
        }

        const start =
          preferredWeek !== undefined &&
          available.some((week) => week.weekStart === preferredWeek)
            ? preferredWeek
            : (available[0]?.weekStart ?? null);

        if (start === null) {
          next = null;
        } else {
          const week: WeeklyInsights = await api.week(start);
          if (generation !== loadGeneration) return;

          next = {
            insights: week.insights,
            range: selected,
            title: formatWeekRange(week.weekStart),
            comparison: previousPeriodLabel(week.insights.previous),
          };
        }
      } else {
        const data = await api.insights({
          range: selected,
          from: selected === "custom" ? from : undefined,
          to: selected === "custom" ? to : undefined,
        });
        if (generation !== loadGeneration) return;

        // An empty range can still belong to an account with plays elsewhere;
        // only a full-history check can tell the two empty copies apart.
        if (data.totals.listens > 0) {
          setEverPlayed(true);
        } else if (selected === "all") {
          setEverPlayed(false);
        } else {
          const all = await api.insights({ range: "all" });
          if (generation !== loadGeneration) return;
          setEverPlayed(all.totals.listens > 0);
        }

        next = {
          insights: data,
          range: selected,
          title: rangeTitle(data),
          comparison: previousPeriodLabel(data.previous),
        };
      }

      setState({ status: "ready", view: next });
      setRefreshError(null);
      ensureSyncPolling();
    } catch (error) {
      if (generation !== loadGeneration) return;

      if (state().status === "ready") {
        // The old numbers stay put; the notice says the selection did not
        // load, rather than replacing the page with an error.
        setRefreshError(apiFailureMessage(error));
      } else {
        setState({ status: "error", message: apiFailureMessage(error) });
      }
    } finally {
      if (generation === loadGeneration) {
        setRefreshing(false);
        setRetrying(false);
      }
    }
  };

  /** Range and custom-date changes are URL changes; the loader follows them. */
  const applyRange = (next: StatsRange) => {
    if (next === range()) return;

    // Entering Week opens its newest week (no `week` value); entering Custom
    // carries the last-used dates, or the default 30 days.
    setParams(
      overviewSearchParams({
        range: next,
        from: customFrom(),
        to: customTo(),
      }),
    );
  };

  const applyCustomRange = (next: { from: string; to: string }) => {
    // Applying the default window from a preset still has to switch to
    // Custom, so only an unchanged custom range is a no-op.
    if (
      range() === "custom" &&
      next.from === customFrom() &&
      next.to === customTo()
    ) {
      return;
    }

    setParams(
      overviewSearchParams({
        range: "custom",
        from: next.from,
        to: next.to,
      }),
    );
  };

  /** The newest week is the default, so navigating to it leaves the URL clean. */
  const chooseWeek = (start: string | null) => {
    if (start === null || start === weekStart()) return;

    setParams({ week: start === weeks()[0]?.weekStart ? undefined : start });
  };

  let loadGeneration = 0;
  let pollTimer: number | undefined;

  // The dashboard's value moment, recorded once per range the person opens.
  // The server render never runs an effect, and a re-render with the same
  // range does not repeat it.
  createEffect(
    () => range(),
    (selected) => {
      capture("overview_viewed", { range: selected });
    },
  );

  // Solid 2 splits an effect into a tracked compute and a runner; only the
  // URL's range inputs belong to the compute, because everything `load`
  // touches (its own state, the week list) would re-trigger itself. A custom
  // range only reads its dates when it is selected, so a stray `from`/`to`
  // on another range cannot cause a second request. The server render computes
  // but never runs the effect, so the page fetches only in a browser.
  createEffect(
    () => {
      const selected = range();
      const dates = selected === "custom" ? custom() : null;

      return [
        selected,
        dates?.from,
        dates?.to,
        selected === "7d" ? requestedWeek() : undefined,
        reload(),
      ] as const;
    },
    () => {
      untrack(() => void load());
    },
  );

  let disposed = false;
  const pollController = new AbortController();

  /** One poll, skipped while the tab is hidden: a background tab wastes calls. */
  const poll = async () => {
    if (disposed || document.visibilityState !== "visible") return;

    const answer = await fetchNowPlaying(pollController.signal);

    // An aborted request belongs to a page that has gone; it must not write a
    // value the next page would show.
    if (disposed || pollController.signal.aborted) return;

    // A failed poll keeps the last good card. Only a successful body can say
    // "nothing is playing".
    if (answer.ok) updateNowPlaying(answer.info);
  };

  let syncPollTimer: number | undefined;
  let dataPollTimer: number | undefined;
  let checkingFirstSync = false;
  let syncPollAttempt = 0;
  let syncPollRestart = false;

  /** Whether the page is still waiting for the first sync to supply plays. */
  const firstSyncWaiting = () =>
    state().status === "ready" && historyOn() && nothingYet();

  const cancelSyncPoll = () => {
    if (syncPollTimer !== undefined) {
      window.clearTimeout(syncPollTimer);
      syncPollTimer = undefined;
    }
  };

  const scheduleNextSyncPoll = () => {
    cancelSyncPoll();

    if (disposed) return;

    const delay = firstSyncPollDelayMs(syncPollAttempt);
    syncPollAttempt += 1;
    syncPollTimer = window.setTimeout(() => {
      syncPollTimer = undefined;
      void pollFirstSync();
    }, delay);
  };

  const ensureSyncPolling = () => {
    if (disposed || checkingFirstSync || syncPollTimer !== undefined) return;
    if (document.visibilityState !== "visible") return;
    if (!firstSyncWaiting()) return;

    scheduleNextSyncPoll();
  };

  /**
   * Restarts the first-sync schedule after history turns on or the tab becomes
   * visible again: the next check runs at once and the backoff starts over.
   */
  const restartSyncPoll = () => {
    if (disposed) return;

    syncPollAttempt = 0;
    syncPollRestart = false;
    cancelSyncPoll();

    if (!firstSyncWaiting()) return;

    if (checkingFirstSync) {
      syncPollRestart = true;
    } else if (document.visibilityState === "visible") {
      void pollFirstSync();
    }
  };

  /**
   * Waits for the account's first sync while the page is showing the empty
   * first-run state. The worker writes the plays; this notices them, records
   * the value moment, and reloads so the person sees their numbers instead of
   * a page that still says "waiting". Checks start fast after history turns on
   * and back off to the 30-second cap while the sync is slow.
   */
  const pollFirstSync = async () => {
    if (disposed || checkingFirstSync) return;
    if (document.visibilityState !== "visible") return;
    if (!firstSyncWaiting()) return;

    checkingFirstSync = true;
    cancelSyncPoll();

    try {
      const all = await api.insights({ range: "all" });

      if (disposed) return;

      const synced = syncCompletedProperties({
        plays: all.totals.listens,
        everPlayed: everPlayed(),
      });

      if (synced === null) return;

      setEverPlayed(true);
      capture("sync_completed", synced);
      setReload((value) => value + 1);
      toast("Your stats are ready", {
        description: `${all.totals.listens.toLocaleString()} plays are now in your overview.`,
      });
    } catch {
      // The empty state keeps waiting; the next check tries again.
    } finally {
      checkingFirstSync = false;

      if (!disposed) {
        if (syncPollRestart && document.visibilityState === "visible") {
          syncPollRestart = false;
          void pollFirstSync();
        } else if (
          firstSyncWaiting() &&
          document.visibilityState === "visible"
        ) {
          scheduleNextSyncPoll();
        } else {
          cancelSyncPoll();
        }
      }
    }
  };

  /** The tab may be backgrounded and come back; poll at once when it does. */
  const onVisibilityChange = (event: Event) => {
    if (
      event.target instanceof Document &&
      event.target.visibilityState === "visible"
    ) {
      void poll();
      restartSyncPoll();

      // A tab that was hidden across a refresh window picks up new numbers
      // the moment it is looked at again.
      if (Date.now() - lastLoadedAt >= dataRefreshIntervalMs) {
        void load(true);
      }
    }
  };

  onSettled(() => {
    void poll();
    pollTimer = window.setInterval(() => void poll(), pollIntervalMs);

    dataPollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, dataRefreshIntervalMs);

    document.addEventListener("visibilitychange", onVisibilityChange);
  });

  onCleanup(() => {
    disposed = true;
    pollController.abort();

    if (pollTimer !== undefined) window.clearInterval(pollTimer);
    cancelSyncPoll();
    if (dataPollTimer !== undefined) window.clearInterval(dataPollTimer);

    document.removeEventListener("visibilitychange", onVisibilityChange);

    // Nothing polls now-playing once this page is gone, so the shell must not
    // keep drawing the last track (and its equaliser) as if it were live.
    updateNowPlaying(null);
  });

  /**
   * The week Rewind should open: the one the navigator is showing, and only
   * for the 7-day range. The loaded list is authoritative; before it answers,
   * the URL's own (validated) value is the best available.
   */
  const rewindWeek = () =>
    range() === "7d" ? (weekStart() ?? requestedWeek()) : undefined;

  /**
   * Rewind keeps the URL's range, its custom dates, and the selected week.
   * `play=1` is only added to the address a plain click navigates to: it must
   * never leak into a copied, shared or open-in-a-new-tab link.
   */
  const rewindHref = (play = false) =>
    storyPath(
      range(),
      range() === "custom" ? customFrom() : undefined,
      range() === "custom" ? customTo() : undefined,
      { play, week: rewindWeek() },
    );

  /**
   * A plain left click carries the user gesture that lets the browser start
   * audio, so it navigates with `play=1`. Window capture runs before the
   * layout's document-level link interception, which is why the click is
   * handled here instead of in the anchor's own handler. Modified clicks fall
   * through to the browser, which opens the clean address in a new tab.
   */
  onSettled(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- it closes over the current URL state
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const target = event.target;

      if (!(target instanceof Element)) return;

      const anchor = target.closest("a[data-rewind-link]");

      if (!(anchor instanceof HTMLAnchorElement)) return;

      event.preventDefault();
      event.stopPropagation();
      navigate(rewindHref(true));
      // The week comes from the same URL state the navigator renders, so the
      // Rewind opens exactly the week the person was looking at.
    };

    window.addEventListener("click", onClick, { capture: true });

    return () => window.removeEventListener("click", onClick, { capture: true });
  });

  const busy = () => state().status === "loading" || refreshing();

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-10 pt-3 md:pt-5">
      {/* A quiet, inline row rather than a boxed toolbar: the range belongs to
          the page heading. The presets stay put; Custom opens its editor
          above the page, so the row never changes size while it is open. */}
      <div class="flex flex-wrap items-center gap-2">
        <OverviewRangeControl
          range={range()}
          custom={custom()}
          today={today()}
          onPreset={applyRange}
          onCustom={applyCustomRange}
        />

        <Show when={refreshing()}>
          {/* The numbers stay visible while the next range loads; this is the
              only sign that the click is doing something. */}
          <span
            role="status"
            class="rounded-pill bg-prev px-2.5 py-1 text-small text-mute"
          >
            Updating…
          </span>
        </Show>

        <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Show when={range() === "7d"}>
            <WeekNavigator
              class="w-full justify-between sm:w-auto sm:justify-start"
              label={
                weekStart() === null
                  ? "This week"
                  : formatWeekRange(weekStart() as string)
              }
              onOlder={
                olderWeek() === undefined
                  ? undefined
                  : () => chooseWeek(olderWeek() ?? null)
              }
              onNewer={
                newerWeek() === undefined
                  ? undefined
                  : () => chooseWeek(newerWeek() ?? null)
              }
            />
          </Show>
          {/* The owner's profile is what there is to share; the button only
              appears once a name is public (T33 owns the toggle). */}
          <div class="hidden md:block">
            <OwnerShare />
          </div>
          <a
            href={rewindHref()}
            data-rewind-link
            class={buttonStyles("primary", "sm")}
          >
            <svg
              viewBox="0 0 24 24"
              fill="currentColor"
              class="size-3.5"
              aria-hidden="true"
            >
              <path d="M8 5.5v13l11-6.5-11-6.5Z" />
            </svg>
            Rewind
          </a>
        </div>
      </div>

      <Show when={refreshError()}>
        {(message) => (
          <RefreshFailure
            class="mt-4"
            message={message()}
            retrying={retrying()}
            onRetry={() => {
              setRetrying(true);
              setReload((value) => value + 1);
            }}
          />
        )}
      </Show>

      {/* At 200% text the headline's intrinsic width is wider than a phone
          column; without `*:min-w-0` the whole track grows and the page clips
          its right edge. */}
      <div
        class="mt-6 grid gap-gap *:min-w-0 md:grid-cols-2 xl:grid-cols-4"
        aria-busy={busy() ? "true" : "false"}
      >
        <Show when={state().status === "error"}>
          <div class="order-1 md:col-span-2 xl:col-span-3 xl:row-start-1">
            <LoadFailure
              message={
                state().status === "error"
                  ? (state() as { message: string }).message
                  : ""
              }
              onRetry={() => {
                setState({ status: "loading" });
                setReload((value) => value + 1);
              }}
            />
          </div>
        </Show>

        <Show when={state().status !== "error"}>
          <div class="order-1 md:col-span-2 xl:col-span-3 xl:row-start-1">
          <Show
            when={state().status !== "loading" || insights() !== null}
            fallback={
              /* Two lines at the real headline's line-height (three on a
                 phone, where the same sentence wraps more); the meta bar is
                 the same 19px row the real meta occupies. */
              <div aria-hidden="true" class="text-headline">
                <div class="skeleton h-[1.04em] w-full rounded-control" />
                <div class="skeleton h-[1.04em] w-full rounded-control" />
                <div class="skeleton h-[1.04em] w-3/5 rounded-control md:hidden" />
                <div class="skeleton mt-3 h-[19px] w-56 rounded-control" />
              </div>
            }
          >
            {/* Replaces the headline skeleton, so it fades in rather than
                appearing all at once (DESIGN.md → Motion → Skeletons). */}
            <div class="fade-in">
              <HeadlineSentence text={headline()} />
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-small text-mute">
              <p class="hidden md:block">{meta()}</p>
              <p class="md:hidden">{mobileMeta()}</p>
              <div class="flex items-center gap-3">
                <Show when={!nothingYet()}>
                  <a
                    href={rewindHref()}
                    data-rewind-link
                    class="no-underline inline-flex items-center gap-1 font-semibold text-cobalt md:hidden"
                  >
                  <svg viewBox="0 0 24 24" fill="currentColor" class="size-3" aria-hidden="true">
                    <path d="M8 5.5v13l11-6.5-11-6.5Z" />
                  </svg>
                    Rewind
                  </a>
                </Show>
                {/* The phone has no action row, so the profile's share button
                    lives beside the month's story link instead. */}
                <div class="md:hidden">
                  <OwnerShare />
                </div>
              </div>
            </div>
          </Show>
          </div>
        </Show>

        {/* The fourth column is always reserved on a wide screen, whether a
            track is playing or not: the headline keeps its three columns, and
            a track arriving or ending cannot move anything. Below xl the
            phone's fixed mini player is the now-playing surface, so the card
            is not in the flow to shift it. */}
        <div class="hidden xl:order-none xl:col-span-1 xl:col-start-4 xl:row-start-1 xl:block xl:min-h-[11.25rem]">
          <Show when={state().status !== "error" ? nowPlaying() : null}>
            {(info) => (
              <NowPlayingCard
                service={info().service}
                title={info().title}
                artist={info().artists.join(", ")}
                imageUrl={info().imageUrl}
                progressMs={info().progressMs ?? undefined}
                durationMs={info().durationMs ?? undefined}
                playing={info().isPlaying}
                class="fade-in h-full"
              />
            )}
          </Show>
        </div>

        {/* The KPI cell is in the grid in every state: the skeleton keeps the
            row's exact height, and only its contents swap. */}
        <Show when={state().status !== "error"}>
          <div class="order-2 md:order-3 md:col-span-2 xl:order-none xl:col-span-4 xl:row-start-2">
            <Show when={state().status === "ready"} fallback={<TileSkeletonRow />}>
              <Show
                when={!empty()}
                fallback={
                  // A first-run account has no numbers to draw. The action
                  // card takes the tiles' place instead of four dead "—"s.
                  <Show when={nothingYet()} fallback={<EmptyTiles />}>
                    <StatsWelcome
                      historyOn={historyOn()}
                      onEnableHistory={
                        historyTarget() === null ? undefined : enableHistory
                      }
                    />
                  </Show>
                }
              >
                <Show when={insights()}>{(data) => <KpiTiles insights={data()} />}</Show>
              </Show>
            </Show>
          </div>
        </Show>
      </div>

      <Show when={state().status === "loading"}>
        <OverviewSkeleton />
      </Show>

      <Show when={state().status === "ready"}>
        <Show
          when={!empty()}
          fallback={
            // A first run already shows the action card in the tiles' row;
            // an empty range on an account with plays keeps the chart context
            // and the "see all time" escape.
            <Show when={!nothingYet()}>
              <div class="mt-gap grid gap-gap xl:grid-cols-4">
                <DailyChart
                  insights={insights() ?? emptyInsights()}
                  empty
                  class="xl:col-span-3"
                />
                <EmptyRange onAllTime={() => applyRange("all")} />
              </div>
            </Show>
          }
        >
          <Show when={insights()}>
            {(data) => (
              <>
                <div class="fade-in mt-gap grid gap-gap xl:grid-cols-4">
                  <DailyChart
                    insights={data()}
                    empty={false}
                    class="xl:col-span-3"
                  />
                  <HourChart
                    insights={data()}
                    empty={false}
                    class="xl:col-span-1"
                  />
                </div>
                <div class="fade-in mt-gap grid gap-gap xl:grid-cols-4">
                  <TopTracksTable insights={data()} class="xl:col-span-3" />
                  <TopArtistsList insights={data()} class="xl:col-span-1" />
                </div>
              </>
            )}
          </Show>
        </Show>
      </Show>
    </main>
  );
}

/* -------------------------------------------------------------------------- */

/** The all-zero insights an empty page's chart draws around. */
const emptyInsights = (): ListeningInsights => ({
  generatedAt: 0,
  totals: {
    listens: 0,
    tracks: 0,
    artists: 0,
    listeningMs: 0,
    activeDays: 0,
    newTracks: 0,
    firstPlayedAtMs: null,
    lastPlayedAtMs: null,
  },
  streak: { current: 0, longest: 0, longestEndedOn: null },
  hours: Array.from({ length: 24 }, () => 0),
  weekdays: Array.from({ length: 7 }, () => 0),
  trend: [],
  trendUnit: "day",
  topTracks: [],
  topArtists: [],
  onePlayTracks: 0,
  lateNightListens: 0,
  busiestDay: null,
});
