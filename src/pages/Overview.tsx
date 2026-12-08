import {
  createEffect,
  createSignal,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type {
  ListeningInsights,
  StatsRange,
  WeeklyHistory,
  WeeklyInsights,
} from "~/api";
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
import { OverviewSkeleton } from "~/components/OverviewSkeleton";
import { RefreshFailure } from "~/components/RefreshFailure";
import { OwnerShare } from "~/components/ShareMenu";
import { StatsWelcome } from "~/components/StatsWelcome";
import { TopArtistsList } from "~/components/TopArtistsList";
import { TopTracksTable } from "~/components/TopTracksTable";
import { WeekNavigator } from "~/components/WeekNavigator";
import {
  emptyHeadline,
  headlineFor,
  noDataHeadline,
} from "~/lib/headline";
import { formatDayShort, formatMonth } from "~/lib/insights";
import {
  overviewRanges,
  peakHour,
  percentChange,
  periodPhrase,
  previousPeriodLabel,
  topArtistName,
} from "~/lib/overview";
import { formatWeekRange } from "~/lib/weeks";
import { buttonStyles } from "~/ui/Button";
import { Segmented } from "~/ui/Segmented";
import { Sheet } from "~/ui/Sheet";
import { Tile } from "~/ui/Tile";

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

/** One poll, skipped while the tab is hidden: a background tab wastes calls. */
const poll = async () => {
  if (document.visibilityState !== "visible") return;

  updateNowPlaying(await fetchNowPlaying());
};

/** The tab may be backgrounded and come back; poll at once when it does. */
const onVisibilityChange = (event: Event) => {
  if (
    event.target instanceof Document &&
    event.target.visibilityState === "visible"
  ) {
    void poll();
  }
};

/** A local `YYYY-MM-DD` offset by days, for the custom range's default. */
const dayOffset = (days: number) => {
  const value = new Date();
  value.setDate(value.getDate() + days);

  const month = String(value.getMonth() + 1).padStart(2, "0");
  const date = String(value.getDate()).padStart(2, "0");

  return `${value.getFullYear()}-${month}-${date}`;
};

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
      You have listening history, but not in this period. Try a wider range.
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

function CustomDates(props: {
  id: string;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  class?: string;
}) {
  const field =
    "h-10 rounded-control border border-line bg-surface px-2 text-body text-ink";

  return (
    <div class={`flex flex-wrap items-end gap-2 ${props.class ?? ""}`}>
      <label class="flex flex-col gap-1 text-small text-mute" for={`${props.id}-from`}>
        From
        <input
          id={`${props.id}-from`}
          type="date"
          class={field}
          value={props.from}
          max={props.to}
          onInput={(event) => props.onFrom(event.currentTarget.value)}
        />
      </label>
      <label class="flex flex-col gap-1 text-small text-mute" for={`${props.id}-to`}>
        To
        <input
          id={`${props.id}-to`}
          type="date"
          class={field}
          value={props.to}
          min={props.from}
          onInput={(event) => props.onTo(event.currentTarget.value)}
        />
      </label>
    </div>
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
 */
export default function OverviewPage() {
  const session = useSession();

  const [range, setRange] = createSignal<StatsRange>("30d");
  const [customFrom, setCustomFrom] = createSignal(dayOffset(-29));
  const [customTo, setCustomTo] = createSignal(dayOffset(0));
  const [weekStart, setWeekStart] = createSignal<string | null>(null);
  const [weeks, setWeeks] = createSignal<WeeklyHistory["weeks"]>([]);
  const [state, setState] = createSignal<OverviewState>({ status: "loading" });
  const [refreshing, setRefreshing] = createSignal(false);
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

  const view = () => {
    const current = state();

    return current.status === "ready" ? current.view : null;
  };

  const insights = () => view()?.insights ?? null;
  const empty = () => (insights()?.totals.listens ?? 0) === 0;

  /** Nothing has ever been recorded, so this is the page's first-run state. */
  const nothingYet = () => empty() && everPlayed() !== true;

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
        ? "History is on; your first plays fill this page in."
        : "Connect a service and turn on history to see your numbers.";
    }

    if (nothingYet()) {
      return historyOn()
        ? "History is on. The next time you listen, your tiles and charts fill in."
        : "Turn on history to see your first chart. We only read the plays you allow, and you can turn it off again any time.";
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

  const load = async () => {
    const generation = ++loadGeneration;
    // Captured once: a signal read after an await could already describe the
    // next request, and the response must be labelled with the range it asked.
    const selected = range();
    const from = customFrom();
    const to = customTo();
    setRefreshError(null);

    if (state().status !== "ready") setState({ status: "loading" });
    else setRefreshing(true);

    try {
      let next: OverviewView | null;

      if (selected === "7d") {
        let available = weeks();

        if (available.length === 0) {
          available = (await api.weeks({ limit: 24 })).weeks;
          if (generation !== loadGeneration) return;
          setWeeks(available);
        }

        if (available.length === 0) {
          next = null;
        } else {
          const start =
            weekStart() !== null &&
            available.some((week) => week.weekStart === weekStart())
              ? (weekStart() as string)
              : (available[0]?.weekStart ?? null);

          if (start === null) {
            next = null;
          } else {
            if (start !== weekStart()) setWeekStart(start);

            const week: WeeklyInsights = await api.week(start);
            if (generation !== loadGeneration) return;

            next = {
              insights: week.insights,
              range: selected,
              title: formatWeekRange(week.weekStart),
              comparison: previousPeriodLabel(week.insights.previous),
            };
          }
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
    } catch (error) {
      if (generation !== loadGeneration) return;

      if (state().status === "ready") {
        setRefreshError(apiFailureMessage(error));

        // Keep the control honest: the numbers on screen are the old range's,
        // so the selection goes back to match them (a failed request for that
        // range stops here instead of bouncing again).
        const shown = view();

        if (shown !== null && shown.range !== selected) setRange(shown.range);
      } else {
        setState({ status: "error", message: apiFailureMessage(error) });
      }
    } finally {
      if (generation === loadGeneration) setRefreshing(false);
    }
  };

  let loadGeneration = 0;
  let pollTimer: number | undefined;

  // Solid 2 splits an effect into a tracked compute and a runner; only the
  // range inputs belong to the compute, because everything `load` touches
  // (its own state, the week list) would re-trigger itself. The server render
  // computes but never runs the effect, so the page fetches only in a browser.
  createEffect(
    () => [range(), weekStart(), customFrom(), customTo(), reload()] as const,
    () => {
      untrack(() => void load());
    },
  );

  onSettled(() => {
    void poll();
    pollTimer = window.setInterval(() => void poll(), pollIntervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
  });

  onCleanup(() => {
    if (pollTimer !== undefined) window.clearInterval(pollTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    // The shell's mini player only has data while this page is polling.
    updateNowPlaying(null);
  });

  /** The story keeps a custom range's dates, so it opens on the same window. */
  const storyHref = () => {
    const selected = view()?.range ?? range();
    const query = new URLSearchParams({ range: selected });

    if (selected === "custom") {
      query.set("from", customFrom());
      query.set("to", customTo());
    }

    return `/story?${query.toString()}`;
  };

  const busy = () => state().status === "loading" || refreshing();

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-10 pt-3 md:pt-5">
      <div class="sticky top-14 z-30 -mx-page border-b border-line/70 bg-paper/95 px-page py-2 backdrop-blur-sm md:static md:mx-0 md:border-b-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
          <div class="flex flex-wrap items-center gap-2">
            <Segmented
              label="Time range"
              options={overviewRanges}
              value={range()}
              onValueChange={(value) => setRange(value)}
            />
            <div class="ml-auto hidden items-center gap-2 md:flex">
              {/* The owner's profile is what there is to share; the button
                  only appears once a name is public (T33 owns the toggle). */}
              <OwnerShare class="hidden md:inline-flex" />
              <Show when={range() === "7d"}>
                <WeekNavigator
                  label={
                    view()?.title ??
                    (weekStart() === null
                      ? "This week"
                      : formatWeekRange(weekStart() as string))
                  }
                  onOlder={
                    olderWeek() === undefined
                      ? undefined
                      : () => setWeekStart(olderWeek() ?? null)
                  }
                  onNewer={
                    newerWeek() === undefined
                      ? undefined
                      : () => setWeekStart(newerWeek() ?? null)
                  }
                />
              </Show>
              <a
                href="/api/stats/export.csv"
                download
                class={buttonStyles("secondary", "sm")}
              >
                Export
              </a>
              <a
                href={storyHref()}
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
                Play your month
              </a>
            </div>
          </div>
        </div>

      <Show when={range() === "7d"}>
        <div class="mt-2 flex md:hidden">
          <WeekNavigator
            class="w-full justify-between"
            label={view()?.title ?? "This week"}
            onOlder={
              olderWeek() === undefined
                ? undefined
                : () => setWeekStart(olderWeek() ?? null)
            }
            onNewer={
              newerWeek() === undefined
                ? undefined
                : () => setWeekStart(newerWeek() ?? null)
            }
          />
        </div>
      </Show>

      <Show when={range() === "custom"}>
        <div class="mt-3 hidden md:block">
          <CustomDates
            id="custom-desktop"
            from={customFrom()}
            to={customTo()}
            onFrom={setCustomFrom}
            onTo={setCustomTo}
          />
        </div>
        <div class="mt-2 flex items-center gap-3 md:hidden">
          <Sheet
            trigger="Choose dates"
            title="Custom range"
            description={`${formatDayShort(customFrom())} – ${formatDayShort(customTo())}`}
          >
            <CustomDates
              id="custom-mobile"
              from={customFrom()}
              to={customTo()}
              onFrom={setCustomFrom}
              onTo={setCustomTo}
            />
          </Sheet>
          <span class="font-mono text-[11px] text-mute">
            {formatDayShort(customFrom())} – {formatDayShort(customTo())}
          </span>
        </div>
      </Show>

      <Show when={refreshError()}>
        {(message) => (
          <RefreshFailure
            class="mt-4"
            message={message()}
            onRetry={() => setReload((value) => value + 1)}
          />
        )}
      </Show>

      <div
        class="mt-6 grid gap-gap md:grid-cols-2 xl:grid-cols-4"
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
          <div
            class={`order-1 md:col-span-2 xl:row-start-1 ${
              nowPlaying() === null ? "xl:col-span-4" : "xl:col-span-3"
            }`}
          >
          <Show
            when={state().status !== "loading" || insights() !== null}
            fallback={
              <>
                <div class="skeleton h-[3.2rem] w-4/5 rounded-control md:h-[4.2rem]" />
                <div class="skeleton mt-4 h-3 w-56 rounded-control" />
              </>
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
                    href={storyHref()}
                    class="no-underline inline-flex items-center gap-1 font-semibold text-cobalt md:hidden"
                  >
                  <svg viewBox="0 0 24 24" fill="currentColor" class="size-3" aria-hidden="true">
                    <path d="M8 5.5v13l11-6.5-11-6.5Z" />
                  </svg>
                    Play your month
                  </a>
                </Show>
                {/* The phone has no action row, so the profile's share button
                    lives beside the month's story link instead. */}
                <OwnerShare class="md:hidden" />
              </div>
            </div>
          </Show>
          </div>
        </Show>

        <Show when={nowPlaying()}>
          {(info) => (
            <NowPlayingCard
              service={info().service}
              title={info().title}
              artist={info().artists.join(", ")}
              imageUrl={info().imageUrl}
              progressMs={info().progressMs ?? undefined}
              durationMs={info().durationMs ?? undefined}
              playing={info().isPlaying}
              class="order-3 md:order-2 md:col-span-2 xl:order-none xl:col-span-1 xl:col-start-4 xl:row-start-1"
            />
          )}
        </Show>

        <Show when={state().status === "ready"}>
          <div class="order-2 md:order-3 md:col-span-2 xl:order-none xl:col-span-4 xl:row-start-2">
            <Show when={!empty()} fallback={<EmptyTiles />}>
              <Show when={insights()}>{(data) => <KpiTiles insights={data()} />}</Show>
            </Show>
          </div>
        </Show>
      </div>

      <Show when={state().status === "loading"}>
        <div class="mt-6">
          <OverviewSkeleton />
        </div>
      </Show>

      <Show when={state().status === "ready"}>
        <Show
          when={!empty()}
          fallback={
            <>
              <div class="mt-gap grid gap-gap xl:grid-cols-4">
                <DailyChart
                  insights={insights() ?? emptyInsights()}
                  empty
                  class="xl:col-span-3"
                />
                <Show
                  when={nothingYet()}
                  fallback={<EmptyRange onAllTime={() => setRange("all")} />}
                >
                  <StatsWelcome historyOn={historyOn()} />
                </Show>
              </div>
            </>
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
