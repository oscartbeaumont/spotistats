import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import type { JSX } from "@solidjs/web";

import type { ListeningInsights } from "~/api";
import { capture, captureError } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import {
  pause as pausePlayback,
  playbackStatus,
  resume as resumePlayback,
  startRewindPlayback,
  stop as stopPlayback,
} from "~/client/spotifyPlayback";
import { CoverImage } from "~/components/CoverImage";
import { formatHour } from "~/lib/insights";
import { prefersReducedMotion } from "~/lib/motion";
import {
  buildStoryCards,
  statsRangeFromParam,
  storyMonthName,
  storyRangeFromStats,
  storyShareUrl,
  weekStartFromParam,
  type BusiestCard,
  type HoursCard,
  type IntroCard,
  type StoryCard,
  type StreakCard,
  type SummaryCard,
  type TimeCard,
  type TopArtistCard,
  type TopTrackCard,
} from "~/lib/story";
import {
  initialStoryNav,
  storyNavReducer,
  type StoryNavAction,
} from "~/lib/storyNav";
import { formatWeekRange } from "~/lib/weeks";
import { toast } from "~/ui/Toast";

/** How long a card holds before the story moves on, in milliseconds. */
const slideDurationMs = 7_000;

type StoryState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly insights: ListeningInsights }
  | { readonly status: "error"; readonly message: string };

const number = (value: number) => value.toLocaleString("en");

/** An ISO day from the query string, or undefined when it is not one. */
const dateParam = (value: unknown): string | undefined =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : undefined;

/** A real button or link inside the card owns its own pointer events. */
const isInteractive = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("a, button") !== null;

/* -------------------------------------------------------------------------- */
/* Card pieces                                                                */

function StatRow(props: { label: string; value: JSX.Element }) {
  return (
    <div class="story-rule flex items-baseline justify-between gap-4 py-3 text-[0.8125rem]">
      <dt class="opacity-70">{props.label}</dt>
      <dd class="text-right font-semibold">{props.value}</dd>
    </div>
  );
}

function Wordmark() {
  return <p class="story-wordmark">spotistats.app</p>;
}

function Progress(props: {
  count: number;
  index: number;
  progress: number;
}) {
  return (
    <div class="story-progress" aria-hidden="true">
      <For each={Array.from({ length: props.count }, (_, index) => index)}>
        {(position) => (
          <span class="story-progress-track">
            <span
              class="story-progress-fill"
              style={{
                transform: `scaleX(${
                  position < props.index
                    ? 1
                    : position === props.index
                      ? props.progress
                      : 0
                })`,
              }}
            />
          </span>
        )}
      </For>
    </div>
  );
}

function IntroSlide(props: { card: IntroCard }) {
  return (
    <>
      <p class="story-label">{props.card.rangeLabel}</p>
      <div class="story-reveal mt-5">
        <p class="story-value">{number(props.card.listens)}</p>
        <p class="story-unit mt-1">plays</p>
        <p class="mt-5 text-[0.9375rem] opacity-80">
          {number(props.card.tracks)} tracks · {number(props.card.artists)} artists ·{" "}
          {props.card.hours} hours
        </p>
      </div>
      <div class="mt-auto">
        <dl>
          <StatRow label="Tracks" value={number(props.card.tracks)} />
          <StatRow label="Artists" value={number(props.card.artists)} />
          <StatRow
            label="Active days"
            value={
              props.card.totalDays === null
                ? number(props.card.activeDays)
                : `${number(props.card.activeDays)} of ${props.card.totalDays}`
            }
          />
        </dl>
        <div class="mt-4">
          <Wordmark />
        </div>
      </div>
    </>
  );
}

function TimeSlide(props: { card: TimeCard }) {
  return (
    <>
      <p class="story-label">Listening time</p>
      <div class="story-reveal mt-5">
        <p class="story-value">{props.card.headline}</p>
        <p class="story-unit mt-1">{props.card.unit}</p>
      </div>
      <div class="mt-auto">
        <dl>
          <StatRow
            label="Days of music"
            value={props.card.daysOfMusic ?? "Under a day"}
          />
          <StatRow
            label="Active days"
            value={
              props.card.totalDays === null
                ? number(props.card.activeDays)
                : `${number(props.card.activeDays)} of ${number(props.card.totalDays)}`
            }
          />
          <Show when={props.card.averagePerDay}>
            {(average) => (
              <StatRow label="Average per day" value={average()} />
            )}
          </Show>
        </dl>
        <div class="mt-4">
          <Wordmark />
        </div>
      </div>
    </>
  );
}

function TopArtistSlide(props: { card: TopArtistCard }) {
  return (
    <>
      <p class="story-label">Top artist</p>
      <div class="story-reveal mt-4">
        <h2 class="story-name line-clamp-2">{props.card.name}</h2>
        <p class="mt-2 text-[0.9375rem] opacity-85">
          {number(props.card.listens)} plays · {props.card.share}% of your plays
        </p>
      </div>
      <ol class="mt-8">
        <For each={props.card.ranks}>
          {(rank) => (
            <li class="story-rule flex items-baseline gap-3 py-3 text-[0.9375rem]">
              <span class="w-4 shrink-0 font-mono text-[0.75rem] opacity-60">
                {rank.rank}
              </span>
              <span class="min-w-0 flex-1 truncate" title={rank.name}>
                {rank.name}
              </span>
              <span class="shrink-0 font-mono text-[0.75rem]">
                {number(rank.listens)} plays
              </span>
            </li>
          )}
        </For>
      </ol>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function TopTrackSlide(props: { card: TopTrackCard }) {
  return (
    <>
      <p class="story-label">Top track</p>
      <CoverImage
        src={props.card.imageUrl}
        alt=""
        class="story-reveal mt-5 size-[92px] shrink-0 rounded-[10px] object-cover"
      />
      <h2 class="story-name story-name--song mt-4 line-clamp-2">
        {props.card.name}
      </h2>
      <p class="mt-1 text-[0.9375rem] opacity-85">
        {props.card.artistNames} · {number(props.card.listens)} plays
      </p>
      <ol class="mt-4">
        <For each={props.card.ranks}>
          {(rank) => (
            <li class="story-rule flex items-baseline gap-3 py-3 text-[0.9375rem]">
              <span class="w-4 shrink-0 font-mono text-[0.75rem] opacity-60">
                {rank.rank}
              </span>
              <span class="min-w-0 flex-1 truncate" title={rank.name}>
                {rank.name}
              </span>
              <span class="shrink-0 font-mono text-[0.75rem]">
                {number(rank.listens)} plays
              </span>
            </li>
          )}
        </For>
      </ol>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function HoursSlide(props: { card: HoursCard }) {
  const peak = () => Math.max(1, ...props.card.hours);
  const height = (value: number) => `${Math.max(4, Math.round((value / peak()) * 100))}%`;

  return (
    <>
      <p class="story-label">When you listen</p>
      <div class="story-reveal mt-4">
        <p class="story-value">{formatHour(props.card.peakHour)}</p>
        <p class="story-unit--quiet mt-1">was your busiest hour</p>
      </div>
      <div class="mt-8 flex h-16 items-end gap-[3px]" aria-hidden="true">
        <For each={props.card.hours}>
          {(value, index) => (
            <span
              class="story-bar flex-1 rounded-t-[2px]"
              style={{
                height: height(value),
                "background-color":
                  index() === props.card.peakHour
                    ? "var(--color-coral)"
                    : "currentColor",
                opacity: index() === props.card.peakHour ? 1 : 0.4,
                "animation-delay": `${index() * 12}ms`,
              }}
            />
          )}
        </For>
      </div>
      <div class="mt-2 flex justify-between font-mono text-[0.625rem] opacity-55">
        <span>12am</span>
        <span>4am</span>
        <span>8am</span>
        <span>12pm</span>
        <span>4pm</span>
        <span>8pm</span>
        <span>11pm</span>
      </div>
      <Show when={props.card.lateNightShare}>
        {(share) => (
          <p class="mt-5 text-[0.9375rem]">
            {share()}% of your plays were between 10pm and 5am
          </p>
        )}
      </Show>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function StreakSlide(props: { card: StreakCard }) {
  const filled = () => Math.min(35, Math.max(0, props.card.current));
  const month = () =>
    props.card.longestEndedOn === null
      ? null
      : storyMonthName(props.card.longestEndedOn);

  return (
    <>
      <p class="story-label">Streak</p>
      <div class="story-reveal mt-5">
        <p class="story-value">{number(props.card.current)}</p>
        <p class="story-unit mt-1">days in a row</p>
      </div>
      <Show when={month()}>
        {(value) => (
          <p class="mt-4 text-[0.9375rem] opacity-80">
            Longest: {props.card.longest} days, in {value()}
          </p>
        )}
      </Show>
      <div class="mt-8 grid grid-cols-7 gap-2" aria-hidden="true">
        <For each={Array.from({ length: 35 }, (_, index) => index)}>
          {(index) => (
            <span
              class="aspect-square rounded-[4px]"
              style={{
                "background-color": "currentColor",
                opacity: index >= 35 - filled() ? 0.9 : 0.12,
              }}
            />
          )}
        </For>
      </div>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function BusiestSlide(props: { card: BusiestCard }) {
  return (
    <>
      <p class="story-label">Busiest day</p>
      <div class="story-reveal mt-4">
        <p class="story-value">
          <time datetime={props.card.dateIso}>{props.card.date}</time>
        </p>
        <p class="story-unit--quiet mt-1">
          {number(props.card.plays)} plays in one day
        </p>
      </div>
      <Show when={props.card.onePlayText}>
        {(text) => (
          <div class="mt-8 rounded-[10px] bg-surface p-4 text-ink">
            <p class="text-small font-semibold">Across this range</p>
            <p class="mt-1 text-small text-mute">{text()}</p>
          </div>
        )}
      </Show>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function SummarySlide(props: { card: SummaryCard; onShare: () => void }) {
  return (
    <>
      <p class="story-label">{props.card.rangeLabel}</p>
      <h2 class="story-name story-name--song story-reveal mt-4">
        Your highlights
      </h2>
      <dl class="mt-6">
        <Show when={props.card.topArtist}>
          {(artist) => <StatRow label="Top artist" value={artist()} />}
        </Show>
        <Show when={props.card.topSong}>
          {(song) => <StatRow label="Top song" value={song()} />}
        </Show>
        <StatRow label="Plays" value={number(props.card.plays)} />
        <StatRow label="Hours" value={props.card.hours} />
        <StatRow label="Longest streak" value={`${props.card.streak} days`} />
      </dl>
      <button
        type="button"
        class="story-reveal mt-6 inline-flex h-9 w-fit items-center gap-2 rounded-control border border-surface/60 px-3 text-small font-semibold text-surface transition-colors duration-[var(--dur-hover)] hover:bg-surface/10"
        onClick={props.onShare}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="size-4"
          aria-hidden="true"
        >
          <path d="M12 16V4" />
          <path d="m7 9 5-5 5 5" />
          <path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
        </svg>
        {props.card.shareLabel}
      </button>
      <div class="mt-auto pt-6">
        <Wordmark />
      </div>
    </>
  );
}

function CardBody(props: { card: StoryCard; onShare: () => void }) {
  const card = () => props.card;

  return (
    <Switch>
      <Match when={card().kind === "intro"}>
        <IntroSlide card={card() as IntroCard} />
      </Match>
      <Match when={card().kind === "time"}>
        <TimeSlide card={card() as TimeCard} />
      </Match>
      <Match when={card().kind === "topArtist"}>
        <TopArtistSlide card={card() as TopArtistCard} />
      </Match>
      <Match when={card().kind === "topTrack"}>
        <TopTrackSlide card={card() as TopTrackCard} />
      </Match>
      <Match when={card().kind === "hours"}>
        <HoursSlide card={card() as HoursCard} />
      </Match>
      <Match when={card().kind === "streak"}>
        <StreakSlide card={card() as StreakCard} />
      </Match>
      <Match when={card().kind === "busiest"}>
        <BusiestSlide card={card() as BusiestCard} />
      </Match>
      <Match when={card().kind === "summary"}>
        <SummarySlide card={card() as SummaryCard} onShare={props.onShare} />
      </Match>
    </Switch>
  );
}

/* -------------------------------------------------------------------------- */
/* The page                                                                   */

interface SlideView {
  readonly card: StoryCard;
  readonly index: number;
  readonly revision: number;
  readonly direction: 1 | -1;
}

/**
 * The listening story (T35).
 *
 * A full-viewport viewer: one 390x693 card on a desktop, full-bleed on a
 * phone, eight progress segments and an auto-advance that can be paused. Arrow
 * keys, the side arrows and a tap on either half of the card navigate; Escape
 * closes. The cards themselves come from `buildStoryCards`, which keeps the
 * data rules pure and tested.
 */
export default function RewindPage() {
  const navigate = useNavigate();
  const session = useSession();
  const [params] = useSearchParams();

  /** A custom range only means something with both dates; otherwise a month. */
  const requestedRange = () =>
    statsRangeFromParam(
      typeof params.range === "string" ? params.range : undefined,
    );

  const from = () => dateParam(params.from);
  const to = () => dateParam(params.to);

  /**
   * The named week behind `?range=7d&week=YYYY-MM-DD`. The Overview's week
   * navigator puts it in the link, and the week endpoint is the only read that
   * returns that exact Monday-to-Sunday window rather than the last 7 days.
   */
  const week = () =>
    range() === "7d" ? weekStartFromParam(dateParam(params.week)) : undefined;

  /**
   * The intro's label names the week when there is one. The cards are still
   * built from the week's insights, and the share URL carries the same week.
   */
  const weekLabel = () => {
    const selected = week();

    return selected === undefined
      ? undefined
      : `WEEK OF ${formatWeekRange(selected).toUpperCase()}`;
  };

  const range = () =>
    requestedRange() === "custom" && (from() === undefined || to() === undefined)
      ? "30d"
      : requestedRange();

  const [state, setState] = createSignal<StoryState>({ status: "loading" });
  const [nav, setNav] = createSignal(initialStoryNav(1));
  const [progress, setProgress] = createSignal(0);

  /** The period every playback and share action refers to. */
  const playbackQuery = () => ({
    range: range(),
    from: range() === "custom" ? from() : undefined,
    to: range() === "custom" ? to() : undefined,
    week: week(),
  });

  /**
   * A query flag rather than a preference: the Overview only adds it to a
   * plain click, which is the gesture the browser needs to allow audio.
   */
  const playbackRequested = () =>
    params.play === "1" && session.signedIn();

  const playback = playbackStatus;
  const playbackPlaying = () => playback().state === "playing";
  const playbackConnecting = () => playback().state === "connecting";

  /** Toggle from whichever state the player is in, starting it if needed. */
  const togglePlayback = () => {
    const current = playback();

    if (current.state === "connecting") return;

    if (current.state === "playing") {
      void pausePlayback();

      return;
    }

    if (current.state === "paused") {
      void resumePlayback();

      return;
    }

    void startRewindPlayback(playbackQuery());
  };

  const playbackMessage = () => {
    const current = playback();

    switch (current.state) {
      case "connecting":
        return "Connecting to Spotify…";
      case "paused":
        return "Music paused";
      case "error":
        return current.message;
      default:
        return null;
    }
  };

  const playbackFailed = () => playback().state === "error";

  const playbackNeedsSettings = () => {
    const current = playback();

    return (
      current.state === "error" &&
      (current.code === "no-connection" ||
        current.code === "missing-scopes" ||
        current.code === "reauth-required")
    );
  };

  const dispatch = (action: StoryNavAction) =>
    setNav((current) => storyNavReducer(current, action));

  const cards = createMemo<StoryCard[]>(() =>
    state().status === "ready"
      ? buildStoryCards(
          (state() as { insights: ListeningInsights }).insights,
          storyRangeFromStats(range()),
          { rangeLabel: weekLabel() },
        )
      : [],
  );

  const count = () => cards().length;
  const index = () => Math.min(nav().index, Math.max(0, count() - 1));

  const slide = createMemo<SlideView | undefined>(
    () => {
      const card = cards()[index()];

      if (card === undefined) return undefined;

      return {
        card,
        index: index(),
        revision: nav().revision,
        direction: nav().direction,
      };
    },
    {
      /**
       * Pause, resume and hold change `nav` without moving the story. Keeping
       * the same view stops the keyed `<Show>` remounting the card and
       * replaying its entrance. A new card (a range change recomputes the
       * cards) still updates the view.
       */
      equals: (a, b) =>
        a?.card === b?.card &&
        a?.index === b?.index &&
        a?.revision === b?.revision &&
        a?.direction === b?.direction,
    },
  );

  const load = async () => {
    setState({ status: "loading" });

    try {
      const selectedWeek = week();
      const insights =
        selectedWeek === undefined
          ? await api.insights({
              range: range(),
              from: range() === "custom" ? from() : undefined,
              to: range() === "custom" ? to() : undefined,
            })
          : (await api.week(selectedWeek)).insights;

      setState({ status: "ready", insights });
      capture("rewind_viewed", {
        range: range(),
        autoplay: playbackRequested(),
      });
    } catch (error) {
      captureError(error);
      setState({ status: "error", message: apiFailureMessage(error) });
    }
  };

  // The server renders the shell; the browser fetches the numbers after
  // hydration, exactly like the overview.
  createEffect(
    () => [range(), week()] as const,
    () => {
      untrack(() => void load());
    },
  );

  // A shorter story (fewer cards) clamps the position and restarts the run.
  createEffect(
    () => count(),
    (length) => {
      if (length > 0) dispatch({ type: "setCount", count: length });
    },
  );

  // Start with the Overview's plain click as the user gesture. The visual
  // story never waits for this, and its cleanup pauses whatever was playing.
  onSettled(() => {
    if (playbackRequested()) {
      void startRewindPlayback(playbackQuery());
    }

    return () => {
      void stopPlayback();
    };
  });

  const close = () => navigate("/overview");

  const share = async () => {
    if (typeof window === "undefined") return;

    const url = storyShareUrl(
      window.location.origin,
      range(),
      from(),
      to(),
      week(),
    );

    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "My Spotistats Rewind", url });

        return;
      }

      await navigator.clipboard.writeText(url);
      toast("Link copied", { description: url.replace(/^https?:\/\//, "") });
    } catch (error) {
      // A dismissed share sheet is not a failure.
      if (error instanceof DOMException && error.name === "AbortError") return;

      captureError(error);
      toast("Couldn't share the link", {
        description: "Copy it from the address bar instead.",
      });
    }
  };

  /* Auto-advance. The card owns its own timer so pausing keeps the elapsed
     time and resuming carries on, rather than restarting the slide. Reduced
     motion keeps the timer but draws the segment complete instead of growing
     it. */
  let lastIndex = -1;
  let lastRevision = -1;
  let elapsed = 0;
  let startedAt = 0;
  let frame = 0;
  let timeout: number | undefined;

  const stopTimer = () => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;

    if (timeout !== undefined) {
      window.clearTimeout(timeout);
      timeout = undefined;
    }
  };

  const tick = (now: number) => {
    const total = elapsed + (now - startedAt);
    const value = Math.min(1, total / slideDurationMs);

    setProgress(value);

    if (value >= 1) {
      dispatch({ type: "next" });

      return;
    }

    frame = requestAnimationFrame(tick);
  };

  createEffect(
    () => [index(), nav().revision, nav().paused, count()] as const,
    ([position, revision, paused, length]) => {
      if (position !== lastIndex || revision !== lastRevision) {
        lastIndex = position;
        lastRevision = revision;
        elapsed = 0;
        // The last slide's timer is already being replaced; without this the
        // elapsed time from it would be added to the new slide's clock and
        // could skip it at once.
        startedAt = 0;
        setProgress(0);
      }

      if (startedAt !== 0) {
        elapsed += performance.now() - startedAt;
        startedAt = 0;
      }

      stopTimer();

      // The summary is the end: there is nothing to advance to, so its
      // segment reads complete rather than empty.
      if (length > 0 && position >= length - 1) {
        setProgress(1);

        return;
      }

      if (paused || length <= 1) return;
      if (typeof window === "undefined") return;

      if (prefersReducedMotion()) {
        setProgress(1);
        timeout = window.setTimeout(() => {
          dispatch({ type: "next" });
        }, Math.max(0, slideDurationMs - elapsed));

        return;
      }

      startedAt = performance.now();
      frame = requestAnimationFrame(tick);
    },
  );

  onCleanup(stopTimer);

  /* One gesture handles tap-to-advance, hold-to-pause and swipe-down-to-close.
     A press on a button or link is left alone. */
  let gesture = { x: 0, y: 0, startedAt: 0, paused: false, active: false };

  const onPointerDown = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (isInteractive(event.target)) return;

    gesture = {
      x: event.clientX,
      y: event.clientY,
      startedAt: performance.now(),
      paused: !nav().paused,
      active: true,
    };

    if (gesture.paused) dispatch({ type: "pause" });

    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const finishGesture = (
    event: PointerEvent & { currentTarget: HTMLElement },
  ) => {
    if (!gesture.active) return;

    gesture.active = false;

    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    const held = performance.now() - gesture.startedAt;

    if (gesture.paused) dispatch({ type: "resume" });

    if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      close();

      return;
    }

    // A hold, or a deliberate horizontal swipe, is not a tap.
    if (held >= 300) return;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) return;

    const rect = event.currentTarget.getBoundingClientRect();
    const left = event.clientX - rect.left < rect.width * 0.3;

    dispatch({ type: left ? "prev" : "next" });
  };

  const onPointerCancel = () => {
    if (!gesture.active) return;

    gesture.active = false;

    if (gesture.paused) dispatch({ type: "resume" });
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;

    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        dispatch({ type: "next" });
        return;
      case "ArrowLeft":
        event.preventDefault();
        dispatch({ type: "prev" });
        return;
      case "Escape":
        event.preventDefault();
        close();
        return;
      case " ":
        // A focused button handles Space itself; the page only toggles the
        // story's own pause when nothing else claimed the key.
        if (isInteractive(event.target)) return;
        event.preventDefault();
        dispatch({ type: "togglePause" });
        return;
      default:
        return;
    }
  };

  onSettled(() => {
    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <main class="story-root relative flex min-h-dvh flex-col bg-ink" tabindex="-1">
      <h1 class="sr-only">Your Rewind</h1>
      <p class="sr-only" aria-live="polite">
        {count() === 0
          ? ""
          : `Slide ${index() + 1} of ${count()}${nav().paused ? ", paused" : ""}`}
      </p>

      <div class="flex flex-1 items-stretch justify-center md:items-center md:gap-16 md:p-8">
        <Show when={count() > 1}>
          <button
            type="button"
            class="hidden size-11 shrink-0 place-items-center self-center rounded-full border border-white/20 bg-white/10 text-white transition-colors duration-[var(--dur-hover)] hover:bg-white/20 disabled:opacity-30 md:grid"
            aria-label="Previous slide"
            disabled={index() === 0}
            onClick={() => dispatch({ type: "prev" })}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="size-5"
              aria-hidden="true"
            >
              <path d="m15 5-7 7 7 7" />
            </svg>
          </button>
        </Show>

        <Show
          when={slide()}
          keyed
          fallback={
            <StoryPlaceholder
              state={state()}
              empty={count() === 0}
              onRetry={() => void load()}
              onClose={close}
            />
          }
        >
          {(view) => (
            <article
              class="story-frame relative touch-pan-y select-none overflow-hidden"
              style={{ background: view.card.background, color: view.card.text }}
              aria-roledescription="slide"
              aria-label={`${view.index + 1} of ${count()}`}
              onPointerDown={onPointerDown}
              onPointerUp={finishGesture}
              onPointerCancel={onPointerCancel}
            >
              <div
                class={`flex h-full flex-col px-6 pb-[max(1.5rem,var(--safe-bottom))] pt-[calc(1.5rem+var(--safe-top))] ${view.direction === 1 ? "story-card-enter" : "story-card-enter--back"}`}
              >
                <Progress
                  count={count()}
                  index={view.index}
                  progress={progress()}
                />
                <CardBody card={view.card} onShare={() => void share()} />
              </div>
            </article>
          )}
        </Show>

        <Show when={count() > 1}>
          <button
            type="button"
            class="hidden size-11 shrink-0 place-items-center self-center rounded-full border border-white/20 bg-white/10 text-white transition-colors duration-[var(--dur-hover)] hover:bg-white/20 disabled:opacity-30 md:grid"
            aria-label="Next slide"
            disabled={index() >= count() - 1}
            onClick={() => dispatch({ type: "next" })}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="size-5"
              aria-hidden="true"
            >
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
        </Show>
      </div>

      <Show when={state().status === "ready" && count() > 0}>
        <div class="pointer-events-none absolute bottom-[calc(3.75rem+var(--safe-bottom))] left-[calc(1rem+var(--safe-left))] z-20 max-w-[min(24rem,70%)] text-small text-paper/85 md:bottom-[max(1.5rem,var(--safe-bottom))] md:left-[max(1.5rem,var(--safe-left))]">
          <Show when={playbackMessage()}>
            {(message) => (
              <p
                class="pointer-events-auto inline-flex flex-wrap items-center gap-2 rounded-control bg-ink/70 px-3 py-1.5 backdrop-blur-sm"
                role="status"
                aria-live="polite"
              >
                <span>{message()}</span>
                <Show when={playbackFailed()}>
                  <button
                    type="button"
                    class="font-semibold text-paper underline underline-offset-2"
                    onClick={() => void startRewindPlayback(playbackQuery())}
                  >
                    Try again
                  </button>
                </Show>
                <Show when={playbackNeedsSettings()}>
                  <a
                    href="/settings/connections"
                    class="font-semibold text-paper underline underline-offset-2"
                  >
                    Open Settings
                  </a>
                </Show>
              </p>
            )}
          </Show>
        </div>

        <div class="absolute bottom-[calc(1rem+var(--safe-bottom))] right-[calc(1rem+var(--safe-right))] z-20 flex gap-2 md:bottom-[max(1.5rem,var(--safe-bottom))] md:right-[max(1.5rem,var(--safe-right))]">
          <Show when={session.signedIn()}>
            <button
              type="button"
              class="grid size-10 place-items-center rounded-full bg-paper text-ink shadow-sm transition-opacity duration-[var(--dur-hover)] hover:opacity-85 disabled:opacity-60"
              aria-label={
                playbackPlaying() ? "Pause music" : "Play music"
              }
              aria-pressed={playbackPlaying() ? "true" : "false"}
              aria-busy={playbackConnecting() ? "true" : "false"}
              disabled={playbackConnecting()}
              onClick={togglePlayback}
            >
              <Show
                when={playbackPlaying()}
                fallback={
                  <svg viewBox="0 0 24 24" fill="currentColor" class="size-4" aria-hidden="true">
                    <path d="M8 5.5v13l11-6.5-11-6.5Z" />
                  </svg>
                }
              >
                <svg viewBox="0 0 24 24" fill="currentColor" class="size-4" aria-hidden="true">
                  <rect x="7" y="5" width="3.5" height="14" rx="1" />
                  <rect x="13.5" y="5" width="3.5" height="14" rx="1" />
                </svg>
              </Show>
            </button>
          </Show>
          <button
            type="button"
            class="grid size-10 place-items-center rounded-full bg-paper text-ink shadow-sm transition-opacity duration-[var(--dur-hover)] hover:opacity-85"
            aria-label={nav().paused ? "Resume Rewind" : "Pause Rewind"}
            aria-pressed={nav().paused ? "true" : "false"}
            onClick={() => dispatch({ type: "togglePause" })}
          >
            <Show
              when={nav().paused}
              fallback={
                <svg viewBox="0 0 24 24" fill="currentColor" class="size-4" aria-hidden="true">
                  <rect x="7" y="5" width="3.5" height="14" rx="1" />
                  <rect x="13.5" y="5" width="3.5" height="14" rx="1" />
                </svg>
              }
            >
              <svg viewBox="0 0 24 24" fill="currentColor" class="size-4" aria-hidden="true">
                <path d="M8 5.5v13l11-6.5-11-6.5Z" />
              </svg>
            </Show>
          </button>
          <button
            type="button"
            class="grid size-10 place-items-center rounded-full bg-paper text-ink shadow-sm transition-opacity duration-[var(--dur-hover)] hover:opacity-85"
            aria-label="Close Rewind"
            onClick={close}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              class="size-4"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </Show>
    </main>
  );
}

/**
 * The loading, empty and error card. An empty range is not a failed read: it
 * says there is nothing to tell and points at the setting that starts history.
 */
function StoryPlaceholder(props: {
  state: StoryState;
  empty: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const filled = () => props.state.status === "ready" && props.empty;

  return (
    <div
      class="story-frame flex flex-col items-center justify-center gap-4 overflow-hidden bg-white/5 p-6 text-center text-paper"
    >
      <Show
        when={filled()}
        fallback={
          <Show
            when={props.state.status === "error"}
            fallback={
              <p class="story-label" role="status">
                Loading your Rewind…
              </p>
            }
          >
            <div class="w-full rounded-tile bg-surface p-6 text-ink">
              <h2 class="text-card-title font-semibold">Rewind didn't load</h2>
              <p class="mt-2 text-small text-mute">
                {props.state.status === "error" ? props.state.message : ""}
              </p>
              <div class="mt-5 flex flex-col gap-2">
                <button
                  type="button"
                  class="h-10 rounded-control bg-cobalt px-4 text-small font-semibold text-white"
                  onClick={props.onRetry}
                >
                  Try again
                </button>
                <button
                  type="button"
                  class="h-10 rounded-control border border-line px-4 text-small font-semibold text-ink"
                  onClick={props.onClose}
                >
                  Back to Spotistats
                </button>
              </div>
            </div>
          </Show>
        }
      >
        <div class="w-full rounded-tile bg-surface p-6 text-ink">
          <h2 class="text-card-title font-semibold">Nothing to rewind yet</h2>
          <p class="mt-2 text-small text-mute">
            Turn on history for a service. Rewind uses the plays recorded
            after that.
          </p>
          <div class="mt-5 flex flex-col gap-2">
            <button
              type="button"
              class="h-10 rounded-control bg-cobalt px-4 text-small font-semibold text-white"
              onClick={props.onClose}
            >
              Back to Spotistats
            </button>
            <a
              href="/settings/connections"
              class="inline-flex h-10 items-center justify-center rounded-control border border-line px-4 text-small font-semibold text-ink no-underline"
            >
              Open Connections
            </a>
          </div>
        </div>
      </Show>
    </div>
  );
}
