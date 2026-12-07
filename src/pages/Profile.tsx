import {
  action,
  createEffect,
  createMemo,
  createSignal,
  For,
  isPending,
  latest,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";

import { accountApi, apiFailureMessage } from "~/client/api";
import {
  capture,
  captureError,
  identifyUser,
  isSessionExpiredError,
} from "~/client/analytics";
import {
  getCurrentlyPlaying,
  getProfile,
  runSpotify,
  spotifyFailureMessage,
  type SpotifyItem,
  type SpotifyProfile,
} from "~/client/spotify";
import { setAuthStore } from "~/client/storage";
import { CoverImage } from "~/components/CoverImage";
import { ListeningInsights } from "~/components/ListeningInsights";
import {
  WeekHistory,
  WeekNavigator,
} from "~/components/WeeklyInsightsControls";
import {
  ProfileHeaderSkeleton,
  StatsRailSkeleton,
} from "~/components/ProfileSkeleton";
import { RefreshFailure } from "~/components/RefreshFailure";
import { StatsWelcome } from "~/components/StatsWelcome";
import { formatDate } from "~/lib/format";
import { firstImageUrl } from "~/lib/images";
import {
  DAY_MS,
  browserTimezoneOffset,
  formatDay,
  localDay,
} from "~/lib/insights";
import { createPreviewInsights } from "~/lib/previewInsights";
import { createShortcut } from "~/lib/shortcut";
import { reuseUnchanged } from "~/lib/stable";
import { statsOutcome } from "~/lib/statsOutcome";
import { welcomePhase, type WelcomePhase } from "~/lib/statsWelcome";
import { externalHref } from "~/lib/url";
import type {
  InsightsQuery,
  InsightsRange,
  ListeningInsights as ListeningInsightsData,
  TrackingStatus,
  WeeklyInsights,
} from "~/api";
import {
  createWeeklyDashboard,
  type WeeklyParamsSetter,
} from "~/client/weeklyDashboard";

type ProfileUser = typeof SpotifyProfile.Type;
type OverviewRange = InsightsRange | "weekly";

/** Why the Spotify profile could not be read. */
interface ProfileFailure {
  message: string;
  /** A revoked session needs a fresh login, not another request. */
  sessionExpired: boolean;
}

type ProfileResult =
  | { user: ProfileUser; error: null }
  | { user: null; error: ProfileFailure };

/**
 * One status poll: either the account's state or why it could not be read.
 *
 * A failure is not a disabled account. The two used to collapse into the same
 * fabricated status, which told users their sync was off and offered a
 * reconnect whenever the status service was down.
 */
interface StatsState {
  status: TrackingStatus | null;
  error: string | null;
}

const fetchStatus = async (): Promise<StatsState> => {
  try {
    return { status: await accountApi.status(), error: null };
  } catch (error) {
    return { status: null, error: apiFailureMessage(error) };
  }
};

interface InsightsState {
  data: ListeningInsightsData | null;
  error: string | null;
  weekly: WeeklyInsights | null;
}

const localDateStart = (value: string) => {
  const ms = new Date(`${value}T00:00:00`).getTime();

  return Number.isFinite(ms) ? ms : null;
};

const localDateEnd = (value: string) => {
  const ms = new Date(`${value}T23:59:59.999`).getTime();

  return Number.isFinite(ms) ? ms : null;
};

const fetchInsights = async (query: InsightsQuery): Promise<InsightsState> => {
  try {
    return {
      data: await accountApi.insights(query),
      error: null,
      weekly: null,
    };
  } catch (error) {
    return { data: null, error: apiFailureMessage(error), weekly: null };
  }
};

function ProfileHeader(props: { user: ProfileUser }) {
  return (
    <header class="content-fade-in order-1 border-b-4 border-[#0a0a0a] pb-6 xl:col-start-1 xl:row-start-1">
      <div class="profile-header-row flex flex-wrap items-start gap-5">
        <a
          href={externalHref(props.user.external_urls.spotify)}
          target="_blank"
          rel="noopener"
          class="shrink-0"
        >
          <CoverImage
            src={props.user.images?.[0]?.url}
            alt={props.user.display_name ?? "Profile"}
            class="h-24 w-24 border-4 border-[#0a0a0a] object-cover md:h-28 md:w-28"
          />
        </a>
        <div class="text-column flex-1">
          <div class="mb-1 text-[0.65rem] uppercase tracking-[0.25em] text-[#5c5c5c]">
            Your profile
          </div>
          <h1 class="text-display font-black uppercase leading-none tracking-tighter [overflow-wrap:anywhere]">
            {props.user.display_name ?? props.user.id}
          </h1>
          <p class="mt-2 truncate text-xs uppercase tracking-widest text-[#666]">
            {props.user.email}
          </p>
          <div class="mt-2 flex items-center gap-2">
            <span class="text-sm font-bold">
              {props.user.followers.total.toLocaleString()}
            </span>
            <span class="text-[0.65rem] uppercase tracking-widest text-[#666]">
              followers
            </span>
          </div>
        </div>
        <div class="flex flex-wrap gap-2 md:ml-auto">
          <a
            href="/favourites/tracks"
            class="border-[3px] border-[#0a0a0a] px-4 py-2 text-[0.65rem] font-black uppercase tracking-widest transition hover:bg-[#1DB954] hover:text-black"
          >
            Top Music →
          </a>
          <a
            href={externalHref(props.user.external_urls.spotify)}
            target="_blank"
            rel="noopener"
            class="border-[3px] border-[#0a0a0a] px-4 py-2 text-[0.65rem] font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            Open Spotify ↗
          </a>
        </div>
      </div>
    </header>
  );
}

/** The header's failure state: Spotify did not return the profile. */
function ProfileHeaderError(props: {
  message: string;
  sessionExpired: boolean;
  onRetry: () => void;
}) {
  return (
    <header class="content-fade-in order-1 border-b-4 border-[#0a0a0a] pb-6 xl:col-start-1 xl:row-start-1">
      <div role="alert" class="border-4 border-red-800 p-5">
        <div class="mb-1 text-[0.65rem] uppercase tracking-[0.25em] text-red-700">
          Your profile
        </div>
        <h1 class="text-display-sm font-black uppercase leading-none tracking-tighter [overflow-wrap:anywhere]">
          Couldn't load your Spotify profile
        </h1>
        <p class="mt-3 text-sm leading-7 text-[#555] [overflow-wrap:anywhere]">
          {props.message}
        </p>
        <Show
          when={props.sessionExpired}
          fallback={
            <button
              type="button"
              onClick={props.onRetry}
              class="mt-4 border-4 border-[#0a0a0a] px-6 py-3 text-sm font-black uppercase tracking-wide transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
            >
              Retry
            </button>
          }
        >
          <a
            href="/login"
            rel="external"
            class="mt-4 inline-block border-4 border-[#0a0a0a] bg-[#0a0a0a] px-6 py-3 text-sm font-black uppercase tracking-wide text-[#f0ede8] transition hover:bg-[#1DB954] hover:text-black"
          >
            Log in again →
          </a>
        </Show>
      </div>
    </header>
  );
}

/** One row of the most-recently-listened list. */
function RecentTrackRow(props: { item: TrackingStatus["recent"][number] }) {
  return (
    <a
      href={externalHref(props.item.externalUrl) ?? "#"}
      target="_blank"
      rel="noopener"
      onClick={() =>
        capture("spotify_item_opened", {
          kind: "track",
          surface: "recent",
        })
      }
      class="flex items-center gap-3 border-b-[3px] border-[#0a0a0a] py-3 text-left transition last:border-b-0 hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
    >
      <CoverImage
        src={props.item.imageUrl}
        alt={props.item.name}
        class="h-9 w-9 shrink-0 border-2 border-[#0a0a0a] object-cover"
      />
      <div class="min-w-0 flex-1">
        <p class="truncate text-xs font-black uppercase tracking-tight">
          {props.item.name}
        </p>
        <p class="mt-0.5 truncate text-[0.65rem] text-[#5c5c5c]">
          {props.item.artistNames}
        </p>
        <p class="mt-0.5 text-[0.6rem] uppercase tracking-widest text-[#5c5c5c]">
          {formatDate(props.item.playedAt)}
        </p>
      </div>
    </a>
  );
}

/** The "recently listened" card, including its off and empty states. */
function RecentListensCard(props: {
  status: TrackingStatus;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <section class="border-4 border-[#0a0a0a] p-5">
      <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-xs uppercase tracking-[0.2em] text-[#5c5c5c]">
            Recently Listened
          </div>
          <p class="mt-1 text-[0.6rem] uppercase tracking-widest text-[#666]">
            {props.status.lastSuccessAt
              ? `Synced ${formatDate(props.status.lastSuccessAt)}`
              : "Spotify stats"}
          </p>
        </div>
        <button
          type="button"
          disabled={props.refreshing || !props.status.enabled}
          onClick={props.onRefresh}
          class="shrink-0 border-[3px] border-[#0a0a0a] px-2 py-1.5 text-[0.6rem] font-black uppercase tracking-widest transition disabled:opacity-40 hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          title="Shortcut: R"
        >
          {props.refreshing ? "Queued_" : "Refresh (R)"}
        </button>
      </div>
      <RefreshFailure message={props.refreshError} />
      <Show
        when={props.status.enabled}
        fallback={
          <div class="border-[3px] border-dashed border-[#0a0a0a] p-4">
            <p class="text-xs font-black uppercase tracking-tight">
              Stats are off
            </p>
            <p class="mt-2 text-xs leading-6 text-[#555]">
              Connect stats to keep recent plays here.
            </p>
            <a
              href="/account/stats/login"
              rel="external"
              class="mt-3 inline-block text-[0.65rem] font-black uppercase tracking-widest underline"
            >
              Connect stats →
            </a>
          </div>
        }
      >
        <Show
          when={props.status.recent.length > 0}
          fallback={
            <div class="border-[3px] border-dashed border-[#0a0a0a] p-4">
              <p class="text-xs font-black uppercase tracking-tight">
                No listening data yet
              </p>
              <p class="mt-2 text-xs leading-6 text-[#555]">
                Use Refresh to queue a sync, then this list will update when
                Spotify returns recent plays.
              </p>
            </div>
          }
        >
          <div>
            <For each={props.status.recent}>
              {(item) => <RecentTrackRow item={item} />}
            </For>
          </div>
        </Show>
      </Show>
    </section>
  );
}

/** The sync on/off state, last-sync times and the error line. */
function SyncStatusCard(props: {
  status: TrackingStatus;
  statusError: string | null;
}) {
  return (
    <section class="border-4 border-[#0a0a0a] p-5">
      <div class="mb-3 flex items-center justify-between gap-3">
        <div class="text-xs uppercase tracking-[0.2em] text-[#5c5c5c]">
          Stats Sync
        </div>
        <span
          class={`border-[3px] border-[#0a0a0a] px-2 py-1 text-[0.6rem] font-black uppercase tracking-widest ${
            props.status.enabled
              ? "bg-[#1DB954] text-[#0a0a0a]"
              : "bg-[#0a0a0a] text-[#f0ede8]"
          }`}
        >
          {props.status.enabled ? "On" : "Off"}
        </span>
      </div>
      <Show
        when={props.status.enabled}
        fallback={
          <p class="text-xs leading-6 text-[#555]">
            Turn on stats to keep a history Spotify does not expose.
          </p>
        }
      >
        <dl class="space-y-2 text-[0.6rem] uppercase tracking-widest text-[#666]">
          <div class="flex items-baseline justify-between gap-2">
            <dt>Last sync</dt>
            <dd class="text-right font-bold text-[#0a0a0a]">
              {formatDate(props.status.lastSuccessAt)}
            </dd>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <dt>Newest listen</dt>
            <dd class="text-right font-bold text-[#0a0a0a]">
              {formatDate(props.status.lastPlayedAtMs)}
            </dd>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <dt>Listens tracked</dt>
            <dd class="text-right font-bold text-[#0a0a0a]">
              {props.status.listenCount.toLocaleString()}
            </dd>
          </div>
        </dl>
      </Show>
      <Show when={props.status.lastError}>
        {(error) => (
          <p class="mt-3 text-[0.65rem] leading-5 text-red-700">{error()}</p>
        )}
      </Show>
      <Show when={props.statusError}>
        {(error) => (
          <p class="mt-3 text-[0.65rem] leading-5 text-red-700">
            Couldn't refresh status: {error()}
          </p>
        )}
      </Show>
      <a
        href="/account"
        class="mt-3 inline-block text-[0.65rem] font-black uppercase tracking-widest underline"
      >
        Manage stats →
      </a>
    </section>
  );
}

function StatsRail(props: {
  status: TrackingStatus;
  statusError: string | null;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div class="content-fade-in space-y-4 xl:sticky xl:top-24">
      <RecentListensCard
        status={props.status}
        refreshError={props.refreshError}
        refreshing={props.refreshing}
        onRefresh={props.onRefresh}
      />
      <SyncStatusCard status={props.status} statusError={props.statusError} />
    </div>
  );
}

/**
 * The rail when no status has ever arrived and the request failed.
 *
 * This is not "off": the account may well be enabled, the status service just
 * could not say. A retry re-polls rather than asking for a reconnect.
 */
function StatsStatusUnavailable(props: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div class="content-fade-in space-y-4 xl:sticky xl:top-24">
      <section role="alert" class="border-4 border-red-800 p-5">
        <div class="mb-2 text-xs uppercase tracking-[0.2em] text-red-700">
          Stats status
        </div>
        <p class="text-xs font-black uppercase tracking-tight">
          Stats status unavailable
        </p>
        <p class="mt-2 [overflow-wrap:anywhere] text-xs leading-6 text-[#555]">
          {props.message}
        </p>
        <button
          type="button"
          onClick={props.onRetry}
          class="mt-3 border-[3px] border-[#0a0a0a] px-3 py-2 text-[0.6rem] font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
        >
          Retry
        </button>
      </section>
    </div>
  );
}

const rangeOptions: ReadonlyArray<{ value: InsightsRange; label: string }> = [
  { value: "week", label: "7D" },
  { value: "month", label: "30D" },
  { value: "sixMonths", label: "6M" },
  { value: "all", label: "ALL" },
  { value: "custom", label: "CUSTOM" },
];

function InsightsRangeControl(props: {
  value: OverviewRange;
  fromDate: string;
  toDate: string;
  updating: boolean;
  weeklyEnabled: boolean;
  onChange: (value: OverviewRange) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
}) {
  return (
    <div class="flex flex-wrap items-center gap-2">
      <span class="mr-1 text-[0.6rem] font-black uppercase tracking-[0.2em] text-[#5c5c5c]">
        Range
      </span>
      <Show when={props.weeklyEnabled}>
        <button
          type="button"
          aria-pressed={props.value === "weekly" ? "true" : "false"}
          onClick={() => props.onChange("weekly")}
          class={`border-[3px] border-[#0a0a0a] px-2.5 py-1 text-[0.6rem] font-black uppercase tracking-widest transition ${
            props.value === "weekly"
              ? "bg-[#0a0a0a] text-[#f0ede8]"
              : "hover:bg-[#1DB954] hover:text-black"
          }`}
        >
          WEEK
        </button>
      </Show>
      <For each={rangeOptions}>
        {(option) => (
          <button
            type="button"
            aria-pressed={props.value === option.value ? "true" : "false"}
            onClick={() => props.onChange(option.value)}
            class={`border-[3px] border-[#0a0a0a] px-2.5 py-1 text-[0.6rem] font-black uppercase tracking-widest transition ${
              props.value === option.value
                ? "bg-[#0a0a0a] text-[#f0ede8]"
                : "hover:bg-[#1DB954] hover:text-black"
            }`}
          >
            {option.label}
          </button>
        )}
      </For>
      <Show when={props.value === "custom"}>
        <label class="flex items-center gap-2 border-[3px] border-[#0a0a0a] px-2 py-1 text-[0.55rem] font-black uppercase tracking-widest text-[#5c5c5c]">
          From
          <input
            type="date"
            value={props.fromDate}
            max={props.toDate || undefined}
            onInput={(event) => props.onFromChange(event.currentTarget.value)}
            class="bg-transparent text-[0.6rem] font-bold uppercase tracking-wider text-[#0a0a0a] outline-none"
          />
        </label>
        <label class="flex items-center gap-2 border-[3px] border-[#0a0a0a] px-2 py-1 text-[0.55rem] font-black uppercase tracking-widest text-[#5c5c5c]">
          To
          <input
            type="date"
            value={props.toDate}
            min={props.fromDate || undefined}
            onInput={(event) => props.onToChange(event.currentTarget.value)}
            class="bg-transparent text-[0.6rem] font-bold uppercase tracking-wider text-[#0a0a0a] outline-none"
          />
        </label>
      </Show>
      <Show when={props.updating}>
        <span class="text-[0.6rem] font-black uppercase tracking-widest text-[#5c5c5c]">
          Updating_
        </span>
      </Show>
    </div>
  );
}

/** The insights range, its data, and the handlers that drive both. */
function createInsightsDashboard(props: {
  timezone: number;
  statsNow: () => TrackingStatus | null;
  week: () => string | undefined;
  page: () => string | undefined;
  setParams: WeeklyParamsSetter;
}) {
  const [insightsTick, setInsightsTick] = createSignal(0);
  const [preview, setPreview] = createSignal<ListeningInsightsData | null>(null);
  const [range, setRange] = createSignal<InsightsRange>("all");
  const weeklyRequested = createMemo(
    () => props.week() !== undefined || props.page() !== undefined,
  );
  const effectiveRange = createMemo<OverviewRange>(() => {
    // Unknown is not enabled: without a status the weekly endpoints cannot be
    // known to work, so stay on the plain insights range.
    if (!weeklyRequested() || props.statsNow()?.enabled !== true) return range();

    return "weekly";
  });
  const weekly = createWeeklyDashboard({
    timezone: props.timezone,
    enabled: () => props.statsNow()?.enabled === true,
    active: () =>
      effectiveRange() === "weekly" && props.statsNow()?.enabled === true,
    week: props.week,
    page: props.page,
    setParams: props.setParams,
  });

  const [fromDate, setFromDate] = createSignal(
    localDay(Date.now() - 29 * DAY_MS, props.timezone),
  );

  const [toDate, setToDate] = createSignal(localDay(Date.now(), props.timezone));

  const insights = createMemo(
    () => {
      insightsTick();
      const selected = effectiveRange();

      if (selected === "weekly") return Promise.resolve(null);

      return fetchInsights({
        tzOffset: props.timezone,
        range: selected,
        fromMs: selected === "custom" ? localDateStart(fromDate()) : null,
        toMs: selected === "custom" ? localDateEnd(toDate()) : null,
      });
    },
    // Commit #0: the first load reads as "no insights yet" instead of
    // suspending, so the welcome panel can render while insights are still
    // loading. Refetches use normal pending semantics.
    { loadingValue: null },
  );

  // The last settled answer, so a range change keeps the previous insights on
  // screen while the new ones load.
  const insightsNow = () => latest(insights);

  const insightsPending = () => {
    if (effectiveRange() === "weekly") {
      return props.statsNow()?.enabled !== true || weekly.detailPending();
    }

    // The loading value answers the first read, so this only reports a
    // refetch and never throws.
    return isPending(insights);
  };

  const readyInsights = () => {
    const status = props.statsNow();
    if (!status) return null;

    const state =
      effectiveRange() === "weekly" ? weekly.detail() : insightsNow();

    return state ? { state, status } : null;
  };

  const reloadInsights = () => {
    if (effectiveRange() === "weekly") {
      weekly.reload();

      return;
    }

    setInsightsTick((value) => value + 1);
  };

  const showPreview = () => {
    setPreview(createPreviewInsights());
    capture("insights_preview_opened", {});
  };

  const exitPreview = () => {
    setPreview(null);
    capture("insights_preview_exited", {});
  };

  const changeRange = (next: OverviewRange) => {
    if (next === "weekly" && props.statsNow()?.enabled !== true) return;

    if (next !== "weekly") setRange(next);

    if (next === "weekly") {
      props.setParams(
        { week: weekly.selectedWeek(), page: weekly.historyPage() },
        { scroll: false },
      );
    } else if (weeklyRequested()) {
      props.setParams({ week: null, page: null }, { scroll: false });
    }

    capture("insights_range_changed", { range: next });
  };

  const changeFromDate = (value: string) => {
    setFromDate(value);

    if (value && toDate() && value > toDate()) setToDate(value);
  };

  const changeToDate = (value: string) => {
    setToDate(value);

    if (value && fromDate() && value < fromDate()) setFromDate(value);
  };

  const rangeLabel = () => {
    if (effectiveRange() === "weekly") return weekly.rangeLabel();

    switch (range()) {
      case "week":
        return "Last 7 days";
      case "month":
        return "Last 30 days";
      case "sixMonths":
        return "Last 6 months";
      case "custom":
        return fromDate() && toDate()
          ? `${formatDay(fromDate())} – ${formatDay(toDate())}`
          : "Custom range";
      default:
        return "All time";
    }
  };

  return {
    preview,
    range: effectiveRange,
    weekly,
    fromDate,
    toDate,
    insightsPending,
    readyInsights,
    reloadInsights,
    showPreview,
    exitPreview,
    changeRange,
    changeFromDate,
    changeToDate,
    rangeLabel,
  };
}

/** The now-playing strip shown while Spotify reports a song. */
function NowPlayingCard(props: { track: SpotifyItem }) {
  return (
    <a
      href={externalHref(props.track.external_urls.spotify)}
      target="_blank"
      rel="noopener"
      class="now-playing-card content-fade-in group flex items-center gap-4 border-4 border-[#0a0a0a] bg-[#1DB954] p-4 text-[#0a0a0a] shadow-[8px_8px_0_#0a0a0a] transition hover:-translate-y-0.5 hover:shadow-[10px_10px_0_#0a0a0a]"
    >
      <CoverImage
        src={
          firstImageUrl(props.track.album?.images) ??
          firstImageUrl(props.track.images)
        }
        alt={props.track.name}
        class="h-16 w-16 shrink-0 border-[3px] border-[#0a0a0a] object-cover"
      />
      <div class="min-w-0 flex-1">
        <div class="mb-1 text-[0.65rem] font-black uppercase tracking-[0.25em]">
          Playing Now
        </div>
        <p class="truncate text-xl font-black uppercase tracking-tight md:text-2xl">
          {props.track.name}
        </p>
        <p class="truncate text-xs font-bold uppercase tracking-widest opacity-75">
          {props.track.artists?.map((artist) => artist.name).join(", ") ??
            "Spotify"}
        </p>
      </div>
      <span class="hidden shrink-0 border-[3px] border-[#0a0a0a] px-3 py-2 text-xs font-black uppercase tracking-widest transition group-hover:bg-[#0a0a0a] group-hover:text-[#1DB954] md:inline-block">
        Open Spotify →
      </span>
    </a>
  );
}

/** The insights column: the preview, the range controls or the gate. */
function InsightsPanel(props: {
  preview: ListeningInsightsData | null;
  ready: { state: InsightsState; status: TrackingStatus } | null;
  rangeLabel: string;
  refreshError: string | null;
  refreshing: boolean;
  range: OverviewRange;
  weekly: ReturnType<typeof createWeeklyDashboard>;
  fromDate: string;
  toDate: string;
  updating: boolean;
  onReload: () => void;
  onPreview: () => void;
  onExitPreview: () => void;
  onRefresh: () => void;
  onRangeChange: (value: OverviewRange) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
}) {
  const controls = () => (
    <div class="space-y-4">
      <InsightsRangeControl
        value={props.range}
        fromDate={props.fromDate}
        toDate={props.toDate}
        updating={props.updating}
        weeklyEnabled={props.ready?.status.enabled === true}
        onChange={props.onRangeChange}
        onFromChange={props.onFromChange}
        onToChange={props.onToChange}
      />
      <Show when={props.range === "weekly"}>
        <WeekNavigator
          selectedWeek={props.weekly.selectedWeek}
          currentWeek={props.weekly.currentWeek()}
          earliestWeek={props.weekly.earliestWeek()}
          navigating={props.weekly.navigating()}
          partial={props.weekly.detail()?.weekly?.isPartial}
          onSelect={(week) => void props.weekly.selectWeek(week)}
        />
        <WeekHistory
          weeks={props.weekly.history()?.weeks ?? []}
          selectedWeek={props.weekly.selectedWeek}
          page={props.weekly.historyPage()}
          busy={
            props.weekly.historyBusy() || props.weekly.navigating()
          }
          hasMore={props.weekly.history()?.hasMore ?? false}
          error={props.weekly.historyError()}
          onSelect={(week) => void props.weekly.selectWeek(week)}
          onPageChange={(page) => void props.weekly.changePage(page)}
          onRetry={props.weekly.reload}
        />
      </Show>
    </div>
  );

  return (
    <div class="order-3 min-w-0 xl:col-start-1 xl:row-start-2">
      <Show when={props.preview}>
        {(data) => (
          <div class="content-fade-in">
            <ListeningInsights
              data={data()}
              onReload={props.onReload}
              rangeLabel="Sample data"
              preview
              onExitPreview={props.onExitPreview}
            />
          </div>
        )}
      </Show>
      <Show when={!props.preview && !props.ready && props.updating}>
        <progress
          aria-label="Loading listening insights"
          class="h-3 w-full"
        ></progress>
      </Show>
      <Show when={!props.preview && props.ready}>
        {(ready) => (
          <div
            class={`content-fade-in${props.range === "weekly" ? " weekly-week" : ""}`}
          >
            <Show
              when={ready().state.data}
              fallback={
                <InsightsUnavailable
                  message={
                    ready().state.error ??
                    "Insights could not be loaded. Try again."
                  }
                  onRetry={props.onReload}
                  onPreview={props.onPreview}
                  controls={controls()}
                />
              }
            >
              {(data) => (
                <Show
                  when={
                    data().totals.listens > 0 ||
                    ready().status.listenCount > 0
                  }
                  fallback={
                    <InsightsGate
                      status={ready().status}
                      refreshError={props.refreshError}
                      refreshing={props.refreshing}
                      onPreview={props.onPreview}
                      onRefresh={props.onRefresh}
                    />
                  }
                >
                  <ListeningInsights
                    data={data()}
                    onReload={props.onReload}
                    rangeLabel={props.rangeLabel}
                    range={props.range === "weekly" ? undefined : props.range}
                    controls={controls()}
                  />
                </Show>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}

type InsightsDashboard = ReturnType<typeof createInsightsDashboard>;

/** The whole profile screen, wired to the state the page owns. */
function ProfileDashboard(props: {
  welcome: boolean;
  phase: WelcomePhase;
  listenCount: number;
  error: string | null;
  insightsReady: boolean;
  playing: SpotifyItem | null;
  profile: ProfileUser | null;
  profileError: ProfileFailure | null;
  stats: TrackingStatus | null;
  statusError: string | null;
  insights: InsightsDashboard;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onRetryStatus: () => void;
  onRetryProfile: () => void;
  onDismiss: () => void;
}) {
  return (
    <main class="app-main flex-1 p-8 md:p-16">
      <div class="space-y-8">
        <Show when={props.welcome}>
          <StatsWelcome
            phase={props.phase}
            listenCount={props.listenCount}
            error={props.error}
            insightsReady={props.insightsReady}
            refreshError={props.refreshError}
            refreshing={props.refreshing}
            onRefresh={props.onRefresh}
            onRetryStatus={props.onRetryStatus}
            onDismiss={props.onDismiss}
          />
        </Show>
        <Show when={props.playing}>
          {(track) => <NowPlayingCard track={track()} />}
        </Show>

        <div class="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] xl:items-start">
          <Show
            when={props.profile}
            fallback={
              <Show
                when={props.profileError}
                fallback={<ProfileHeaderSkeleton />}
              >
                {(failure) => (
                  <ProfileHeaderError
                    message={failure().message}
                    sessionExpired={failure().sessionExpired}
                    onRetry={props.onRetryProfile}
                  />
                )}
              </Show>
            }
          >
            {(user) => <ProfileHeader user={user()} />}
          </Show>

          <aside class="order-2 xl:col-start-2 xl:row-span-2 xl:row-start-1">
            <Show
              when={props.stats}
              fallback={
                <Show
                  when={props.statusError}
                  fallback={<StatsRailSkeleton />}
                >
                  {(message) => (
                    <StatsStatusUnavailable
                      message={message()}
                      onRetry={props.onRetryStatus}
                    />
                  )}
                </Show>
              }
            >
              {(status) => (
                <StatsRail
                  status={status()}
                  statusError={props.statusError}
                  refreshError={props.refreshError}
                  refreshing={props.refreshing}
                  onRefresh={props.onRefresh}
                />
              )}
            </Show>
          </aside>

          <InsightsPanel
            preview={props.insights.preview()}
            ready={props.insights.readyInsights()}
            rangeLabel={props.insights.rangeLabel()}
            refreshError={props.refreshError}
            refreshing={props.refreshing}
            range={props.insights.range()}
            weekly={props.insights.weekly}
            fromDate={props.insights.fromDate()}
            toDate={props.insights.toDate()}
            updating={props.insights.insightsPending()}
            onReload={props.insights.reloadInsights}
            onPreview={props.insights.showPreview}
            onExitPreview={props.insights.exitPreview}
            onRefresh={props.onRefresh}
            onRangeChange={props.insights.changeRange}
            onFromChange={props.insights.changeFromDate}
            onToChange={props.insights.changeToDate}
          />
        </div>
      </div>
    </main>
  );
}

/** The page's polling, identity and conversion effects. */
function useProfileEffects(options: {
  profileNow: () => ProfileUser | null;
  connected: boolean;
  welcome: () => boolean;
  phase: () => string;
  statsNow: () => TrackingStatus | null;
  polls: () => number;
  pollLimit: number;
  setPolls: (update: (value: number) => number) => void;
  setTick: (update: (value: number) => number) => void;
  reloadInsights: () => void;
}) {
  createEffect(
    () => options.profileNow(),
    (data) => {
      if (!data) return;
      const displayName = data.display_name ?? data.id;
      identifyUser(data.id, {
        username: displayName,
        email: data.email,
      });
      setAuthStore((current) =>
        current.status === "authenticated"
          ? {
              ...current,
              profile: {
                id: data.id,
                icon: data.images?.[0]?.url,
                url:
                  current.linkToUri && data.uri
                    ? data.uri
                    : data.external_urls.spotify,
                displayName,
                email: data.email,
                followers: data.followers.total,
              },
            }
          : current,
      );
    },
  );

  onSettled(() => {
    const interval = setInterval(() => options.setTick((value) => value + 1), 10000);

    return () => clearInterval(interval);
  });

  // The connection landed: report the conversion once, then drop the one-shot
  // flag from the URL so a reload does not replay it.
  onSettled(() => {
    if (!options.connected) return;
    capture("stats_sync_enabled", {});
    window.history.replaceState(null, "", window.location.pathname || "/");
  });

  // Watch the first sync land instead of leaving the page on zeros. The
  // dashboard's own cadence is ten seconds, which is too slow to show anything
  // happening; this polls only while the welcome panel is waiting.
  createEffect(
    () => options.welcome(),
    (open) => {
      if (!open) return;

      const interval = setInterval(() => {
        const current = options.phase();
        const waiting =
          current === "connecting" ||
          current === "syncing" ||
          current === "unavailable";

        // An unavailable status service is worth re-polling, but the fast
        // cadence must not outlive the same budget the phases share.
        if (!waiting || options.polls() >= options.pollLimit) {
          clearInterval(interval);

          return;
        }

        options.setPolls((value) => value + 1);
        options.setTick((value) => value + 1);
      }, 1500);

      return () => clearInterval(interval);
    },
  );

  // Report the first sync separately from the connect click: it is the moment
  // the feature actually starts working.
  let firstSyncReported = false;
  createEffect(
    () => ({
      phase: options.phase(),
      count: options.statsNow()?.listenCount ?? 0,
    }),
    (current) => {
      if (firstSyncReported || current.phase !== "ready") return;
      firstSyncReported = true;
      capture("stats_sync_first_sync", { listenCount: current.count });
    },
  );

  let lastListenCount: number | null = null;
  createEffect(
    () => options.statsNow()?.listenCount,
    (count) => {
      if (count === undefined) return;

      if (lastListenCount === null) {
        lastListenCount = count;

        return;
      }

      if (count !== lastListenCount) {
        lastListenCount = count;
        options.reloadInsights();
      }
    },
  );
}

/** Whether the stats callback reported a fresh connection. */
function statsCallbackConnected(): boolean {
  return untrack(
    () =>
      statsOutcome(typeof window === "undefined" ? "" : window.location.search)
        ?.kind === "enabled",
  );
}

/** How far the first sync has got before the panel offers a fresh attempt. */
const firstSyncLimit = 40;

export default function ProfilePage() {
  const [params, setParams] = useSearchParams<{ week?: string; page?: string }>();
  const [tick, setTick] = createSignal(0);
  const [refreshing, setRefreshing] = createSignal(false);
  const [refreshError, setRefreshError] = createSignal<string | null>(null);

  const connected = statsCallbackConnected();

  const [welcome, setWelcome] = createSignal(connected);
  const [polls, setPolls] = createSignal(0);
  const timezone = browserTimezoneOffset();

  const [profileAttempt, setProfileAttempt] = createSignal(0);

  // A failed profile request used to reject into the boundary, leaving the
  // header a skeleton forever. Catch it into a result the header can explain
  // and retry.
  const profile = createMemo(() => {
    profileAttempt();

    return runSpotify(getProfile()).then(
      (user): ProfileResult => ({ user, error: null }),
      (error: unknown): ProfileResult => ({
        user: null,
        error: {
          message: spotifyFailureMessage(error),
          sessionExpired: isSessionExpiredError(error),
        },
      }),
    );
  });

  const stats = createMemo(
    () => {
      tick();

      return fetchStatus();
    },
    // The first read has no status yet, which the welcome panel reports as
    // "connecting"; no read should have to catch a not-ready throw for it.
    { loadingValue: { status: null, error: null } },
  );

  const currentlyPlaying = createMemo(
    () => {
      tick();

      // A failed now-playing read hides the card. It is not an error for the
      // whole page, so resolve it as "nothing playing".
      return runSpotify(getCurrentlyPlaying()).catch(() => null);
    },
    // No card is shown until the first answer arrives; the page does not wait
    // on Spotify's player endpoint.
    { loadingValue: null },
  );

  // `latest` keeps the last settled value while a poll is in flight, so the
  // 10-second refresh does not tear down and re-mount the dashboard (which can
  // leave a `<Show>` child reading its narrowed accessor after it unmounts).
  // Before the first value arrives there is nothing to keep, so the read
  // suspends to the app's <Loading> boundary and the route skeleton shows.
  const profileResult = () => latest(profile) ?? null;

  const profileNow = () => profileResult()?.user ?? null;
  const profileError = () => profileResult()?.error ?? null;

  // A failed status poll is not an answer about the account: the status
  // service may be down while sync itself is fine. Keep the last status that
  // did arrive and carry the failure separately (stale-while-error).
  let lastStatus: TrackingStatus | null = null;

  const statsState = createMemo<StatsState>(() => {
    // The status memo is born with a "nothing yet" answer, so this read never
    // suspends. `latest` keeps the last settled status while a poll runs.
    const state = latest(stats);

    if (state.status !== null) {
      lastStatus = state.status;
    }

    return { status: lastStatus, error: state.error };
  });

  const statsNow = () => statsState().status;
  const statusError = () => statsState().error;

  const phase = createMemo(() =>
    welcomePhase({
      seenStatus: statsNow() !== null,
      statusError: statusError(),
      listenCount: statsNow()?.listenCount ?? 0,
      lastSuccessAt: statsNow()?.lastSuccessAt ?? null,
      lastError: statsNow()?.lastError ?? null,
      polls: polls(),
      pollLimit: firstSyncLimit,
    }),
  );

  // The dashboard polls every 10s and each poll parses fresh objects, so
  // `<For>` would rebuild the recent list (and reload its covers) every time.
  // Reuse the previous object for a row that has not changed.
  let previousRecent: TrackingStatus["recent"] = [];

  const stableStats = createMemo(() => {
    const status = statsNow();

    if (!status) return null;

    const recent = reuseUnchanged(
      previousRecent,
      status.recent,
      (item) => `${item.playedAtMs}:${item.name}`,
    );

    previousRecent = recent;

    return { ...status, recent };
  });

  // The memo's loading value is `null`, so this never throws; `latest` keeps
  // the current track on screen while a poll runs.
  const playingNow = () => latest(currentlyPlaying);

  const insights = createInsightsDashboard({
    timezone,
    statsNow,
    week: () => params.week,
    page: () => params.page,
    setParams,
  });

  const queueRefresh = action(function* () {
    yield accountApi.refresh();
    setTick((value) => value + 1);
    insights.reloadInsights();
  });

  const refreshStats = async () => {
    // Unknown is not disabled: without a status there is nothing to refresh
    // yet, but the guard must not read "off" as the same thing.
    if (refreshing() || statsNow()?.enabled !== true) return;
    setRefreshing(true);
    setRefreshError(null);

    try {
      await queueRefresh();
      capture("stats_refresh_requested", {});
    } catch (error) {
      // The button used to reject into the void, so a failed refresh was
      // silent. The next status poll shows the stored error; report this one.
      setRefreshError(apiFailureMessage(error));
      console.error("Stats refresh failed", error);
      captureError(error);
    } finally {
      setRefreshing(false);
    }
  };

  // The status failure is not something a sync refresh can fix: ask the
  // status endpoint again instead of queueing work against an unknown account.
  const retryStatus = () => setTick((value) => value + 1);

  useProfileEffects({
    profileNow,
    connected,
    welcome,
    phase,
    statsNow,
    polls,
    pollLimit: firstSyncLimit,
    setPolls,
    setTick,
    reloadInsights: insights.reloadInsights,
  });

  createShortcut(
    ["r"],
    () => void refreshStats(),
    { preventDefault: false },
  );

  return (
    <ProfileDashboard
      welcome={welcome()}
      phase={phase()}
      listenCount={statsNow()?.listenCount ?? 0}
      error={statsNow()?.lastError ?? null}
      insightsReady={
        insights.preview() !== null || insights.readyInsights() !== null
      }
      playing={playingNow()?.is_playing ? (playingNow()?.item ?? null) : null}
      profile={profileNow()}
      profileError={profileError()}
      stats={stableStats()}
      statusError={statusError()}
      insights={insights}
      refreshError={refreshError()}
      refreshing={refreshing()}
      onRefresh={() => void refreshStats()}
      onRetryStatus={retryStatus}
      onRetryProfile={() => setProfileAttempt((value) => value + 1)}
      onDismiss={() => setWelcome(false)}
    />
  );
}

/** The three things listening insights will show. */
function InsightsFeatureGrid() {
  return (
    <div class="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div class="border-[3px] border-[#0a0a0a] p-4">
        <p class="text-xs font-black uppercase tracking-widest">
          Top artists & tracks
        </p>
        <p class="mt-2 text-xs leading-6 text-[#5c5c5c]">
          All-time favourites, not just Spotify's last 50 plays.
        </p>
      </div>
      <div class="border-[3px] border-[#0a0a0a] p-4">
        <p class="text-xs font-black uppercase tracking-widest">When you listen</p>
        <p class="mt-2 text-xs leading-6 text-[#5c5c5c]">
          Your local hours, weekdays and the shape of the last year.
        </p>
      </div>
      <div class="border-[3px] border-[#0a0a0a] p-4">
        <p class="text-xs font-black uppercase tracking-widest">Streaks & quirks</p>
        <p class="mt-2 text-xs leading-6 text-[#5c5c5c]">
          Listening streaks, long-tail tracks and your night-owl share.
        </p>
      </div>
    </div>
  );
}

function InsightsGate(props: {
  status: TrackingStatus;
  refreshError: string | null;
  refreshing: boolean;
  onPreview: () => void;
  onRefresh: () => void;
}) {
  return (
    <section
      id="insights"
      class="scroll-mt-28 border-4 border-[#0a0a0a] p-6 md:p-8"
    >
      <div class="mb-2 text-xs uppercase tracking-[0.25em] text-[#5c5c5c]">
        Listening Insights
      </div>
      <h2 class="max-w-3xl text-display font-black uppercase leading-none tracking-tighter">
        {props.status.enabled
          ? "Your first listens are on the way"
          : "See what your listening says about you"}
      </h2>
      <p class="mt-4 max-w-2xl text-sm leading-7 text-[#555]">
        {props.status.enabled
          ? "Stats sync is on. Spotify's recent-play window lands shortly, then this page will fill in on its own."
          : "Spotistats can only graph the plays you choose to store. Connect listening stats to build a history Spotify does not keep, or preview the overview with sample data first."}
      </p>
      <InsightsFeatureGrid />
      <Show when={props.status.lastError}>
        {(error) => (
          <pre class="mt-5 overflow-auto border-[3px] border-[#0a0a0a] bg-[#0a0a0a] p-3 text-xs text-red-500">
            <samp>{error()}</samp>
          </pre>
        )}
      </Show>
      <div class="mt-6 flex flex-wrap gap-3">
        <Show
          when={props.status.enabled}
          fallback={
            <a
              href="/account/stats/login"
              rel="external"
              class="border-4 border-[#0a0a0a] bg-[#0a0a0a] px-6 py-3 text-sm font-black uppercase tracking-wide text-[#f0ede8] transition hover:bg-[#1DB954] hover:text-black"
            >
              Connect listening stats →
            </a>
          }
        >
          <button
            type="button"
            disabled={props.refreshing}
            onClick={props.onRefresh}
            class="border-4 border-[#0a0a0a] px-6 py-3 text-sm font-black uppercase tracking-wide transition disabled:opacity-50 hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            {props.refreshing ? "Refreshing_" : "Refresh now"}
          </button>
        </Show>
        <button
          type="button"
          onClick={props.onPreview}
          class="border-4 border-[#0a0a0a] bg-[#1DB954] px-6 py-3 text-sm font-black uppercase tracking-wide transition hover:bg-[#0a0a0a] hover:text-[#1DB954]"
        >
          Preview with sample data →
        </button>
      </div>
      <RefreshFailure message={props.refreshError} />
    </section>
  );
}

function InsightsUnavailable(props: {
  message: string;
  onRetry: () => void;
  onPreview: () => void;
  controls?: JSX.Element;
}) {
  return (
    <section
      id="insights"
      class="scroll-mt-28 border-4 border-red-800 p-6 md:p-8"
    >
      <div class="mb-2 text-xs uppercase tracking-[0.2em] text-red-700">
        Listening Insights
      </div>
      <h2 class="text-2xl font-black uppercase leading-none tracking-tighter">
        Could not load your insights
      </h2>
      <p class="mt-3 max-w-2xl text-sm leading-7 text-[#555]">{props.message}</p>
      <Show when={props.controls}>{(controls) => <div class="mt-6">{controls()}</div>}</Show>
      <div class="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={props.onRetry}
          class="border-4 border-[#0a0a0a] px-6 py-3 text-sm font-black uppercase tracking-wide transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
        >
          Try again
        </button>
        <button
          type="button"
          onClick={props.onPreview}
          class="border-4 border-[#0a0a0a] bg-[#1DB954] px-6 py-3 text-sm font-black uppercase tracking-wide transition hover:bg-[#0a0a0a] hover:text-[#1DB954]"
        >
          Preview with sample data →
        </button>
      </div>
    </section>
  );
}
