import type { JSX } from "@solidjs/web";
import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type { InsightsRange, ListeningInsights } from "~/api";
import { accountApi } from "~/client/api";
import { SpotifyUnauthenticatedError } from "~/client/spotify";
import { AnimatedNumber } from "~/components/AnimatedNumber";
import { CoverImage } from "~/components/CoverImage";
import { errorMessage } from "~/lib/errors";
import { browserTimezoneOffset, formatHour } from "~/lib/insights";
import { createPreviewInsights } from "~/lib/previewInsights";
import {
  buildStoryCards,
  storyInk,
  storyPalette,
  storyPaper,
  storyRangeLabel,
  type StoryCard,
} from "~/lib/story";
import { initialStoryNav, storyNavReducer } from "~/lib/storyNav";

/** The ranges the story supports; `custom` is a dashboard-only choice. */
const parseRange = (value: string | null): InsightsRange => {
  switch (value) {
    case "week":
    case "month":
    case "sixMonths":
    case "all":
      return value;
    default:
      return "month";
  }
};

/** The 60ms stagger step for a card's label → number → context → extras. */
const reveal = (step: number) => `animation-delay:${step * 60}ms`;

/** Focusable elements inside the frame, for the tab trap. */
const FOCUSABLE = 'button, a[href], [tabindex]:not([tabindex="-1"])';

/** How long a card lingers before the story advances on its own. */
const CARD_DURATION_MS = 6000;

/** The headline stat, announced once per card and shown as final text. */
function HeroNumber(props: { value: number; format?: (value: number) => string }) {
  const finalValue = () =>
    props.format
      ? props.format(props.value)
      : props.value.toLocaleString();

  return (
    <div aria-live="polite">
      <span class="story-hero" aria-hidden="true">
        <AnimatedNumber value={props.value} format={props.format} />
      </span>
      <span class="sr-only">{finalValue()}</span>
    </div>
  );
}

/** One decorative, static graphic that sits behind a card's content. */
function Deco(props: { class?: string; children: JSX.Element }) {
  return (
    <div
      aria-hidden="true"
      class={`story-graphic pointer-events-none absolute -z-10 ${props.class ?? ""}`}
    >
      {props.children}
    </div>
  );
}

/** Concentric vinyl grooves for the intro card's top-right corner. */
function VinylRings() {
  return (
    <svg viewBox="0 0 200 200" class="h-full w-full opacity-25">
      <g fill="none" stroke="currentColor" stroke-width="5">
        <circle cx="100" cy="100" r="96" />
        <circle cx="100" cy="100" r="78" />
        <circle cx="100" cy="100" r="60" />
        <circle cx="100" cy="100" r="42" />
      </g>
      <circle cx="100" cy="100" r="10" fill="currentColor" />
    </svg>
  );
}

/** A sixteen-ray sunburst for the time card. */
function Sunburst() {
  return (
    <svg viewBox="0 0 200 200" class="h-full w-full opacity-20">
      <g stroke="currentColor" stroke-width="6">
        {Array.from({ length: 16 }, (_, i) => {
          const angle = (i * Math.PI) / 8;

          return (
            <line
              x1={100 + 32 * Math.cos(angle)}
              y1={100 + 32 * Math.sin(angle)}
              x2={100 + 97 * Math.cos(angle)}
              y2={100 + 97 * Math.sin(angle)}
            />
          );
        })}
      </g>
    </svg>
  );
}

/** A calendar grid's cells; the single filled cell is the busiest day. */
const calendarCells = Array.from({ length: 28 }, (_, i) => i === 11);

/** A receipt-style zigzag edge for the recap card. */
function ReceiptZigzag() {
  const teeth = 25;
  const step = 200 / teeth;

  let d = "M0 14";

  for (let k = 0; k < teeth; k++) {
    d += ` L${k * step + step / 2} 0 L${(k + 1) * step} 14`;
  }

  d += " Z";

  return (
    <svg viewBox="0 0 200 14" preserveAspectRatio="none" class="h-full w-full opacity-90">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

function IntroCardView(props: { card: StoryCard & { kind: "intro" } }) {
  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="-right-[20cqw] -top-[20cqw] h-[66cqw] w-[66cqw]">
        <VinylRings />
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        YOUR {props.card.rangeLabel}
      </div>
      <div class="story-reveal mt-2" style={reveal(1)}>
        <HeroNumber value={props.card.listens} />
        <span class="mt-1 block text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80">
          plays
        </span>
      </div>
      <p class="story-reveal mt-5 max-w-[24ch] text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(2)}>
        across {props.card.tracks.toLocaleString()} tracks and{" "}
        {props.card.artists.toLocaleString()} artists
      </p>
    </div>
  );
}

function TimeCardView(props: { card: StoryCard & { kind: "time" } }) {
  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="-right-[16cqw] top-[6cqw] h-[62cqw] w-[62cqw]">
        <Sunburst />
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        TIME WITH MUSIC
      </div>
      <div class="story-reveal mt-2" style={reveal(1)}>
        <HeroNumber
          value={Number.parseFloat(props.card.headline)}
          format={
            props.card.unit === "HOURS"
              ? (value) => value.toFixed(1)
              : undefined
          }
        />
        <span class="mt-1 block text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80">
          {props.card.unit}
        </span>
      </div>
      <Show when={props.card.daysText}>
        {(text) => (
          <p class="story-reveal mt-5 text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(2)}>
            that's {text()}
          </p>
        )}
      </Show>
      <p class="story-reveal mt-2 text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(3)}>
        on {props.card.activeDays.toLocaleString()} different days
      </p>
    </div>
  );
}

function TopArtistCardView(props: { card: StoryCard & { kind: "topArtist" } }) {
  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="-right-[14cqw] -top-[14cqw] h-[42cqw] w-[42cqw]">
        <svg viewBox="0 0 100 100" class="h-full w-full opacity-20">
          <text
            x="100"
            y="78"
            text-anchor="end"
            font-family="inherit"
            font-size="70"
            font-weight="900"
            fill="currentColor"
          >
            #1
          </text>
        </svg>
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        YOUR TOP ARTIST
      </div>
      <h3 class="story-reveal story-hero-name mt-3" style={reveal(1)}>
        {props.card.name}
      </h3>
      <p class="story-reveal mt-3 text-sm font-bold uppercase tracking-widest opacity-80" style={reveal(2)}>
        {props.card.listens.toLocaleString()} plays
      </p>
      <ol class="story-reveal mt-7 space-y-2" style={reveal(3)}>
        <For each={props.card.ranks}>
          {(artist) => (
            <li class="flex items-baseline justify-between gap-4 border-t-2 border-current/25 pt-2 text-sm font-bold uppercase tracking-wide">
              <span class="min-w-0 truncate">
                <span class="mr-2 opacity-60">{artist.rank}</span>
                {artist.name}
              </span>
              <span class="shrink-0 opacity-60">
                {artist.listens.toLocaleString()} plays
              </span>
            </li>
          )}
        </For>
      </ol>
    </div>
  );
}

function TopTrackCardView(props: { card: StoryCard & { kind: "topTrack" } }) {
  return (
    <div class="flex h-full flex-col justify-center p-7 md:p-10">
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        YOUR TOP SONG
      </div>
      <div class="story-reveal mt-5 flex justify-center" style={reveal(1)}>
        <CoverImage
          src={props.card.imageUrl}
          alt=""
          class="h-auto w-auto max-h-[22cqh] max-w-[58%] border-4 border-[#0a0a0a] shadow-[8px_8px_0_rgba(10,10,10,0.35)]"
        />
      </div>
      <h3 class="story-reveal story-hero-name story-hero-name--song mt-6 text-center" style={reveal(2)}>
        {props.card.name}
      </h3>
      <p class="story-reveal mt-2 text-center text-sm font-bold uppercase tracking-widest opacity-80" style={reveal(2)}>
        {props.card.artistNames}
      </p>
      <p class="story-reveal mt-3 text-center text-sm font-bold uppercase tracking-widest opacity-80" style={reveal(3)}>
        {props.card.listens.toLocaleString()} plays
      </p>
      <ol class="story-reveal mt-6 space-y-1.5" style={reveal(3)}>
        <For each={props.card.ranks}>
          {(track) => (
            <li
              class={`flex items-center gap-3 border-t-2 border-current/25 pt-1.5 text-xs font-bold uppercase tracking-wide ${
                track.rank >= 4 ? "story-rank--hide-short" : ""
              }`}
            >
              <span class="w-4 shrink-0 opacity-60">{track.rank}</span>
              <span class="min-w-0 flex-1 truncate">{track.name}</span>
              <span class="shrink-0 truncate opacity-60">{track.artistNames}</span>
            </li>
          )}
        </For>
      </ol>
    </div>
  );
}

function HoursCardView(props: { card: StoryCard & { kind: "hours" } }) {
  const max = () => Math.max(1, ...props.card.hours);

  return (
    <div class="flex h-full flex-col justify-center p-7 md:p-10">
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em]" style={reveal(0)}>
        WHEN YOU LISTEN
      </div>
      <div class="story-reveal mt-7 flex h-56 items-end gap-[3px]" style={reveal(1)}>
        <For each={props.card.hours}>
          {(count, index) => (
            <div
              class="flex-1"
              style={`height:${Math.max(2, (count / max()) * 100)}%`}
              title={`${formatHour(index())}: ${count.toLocaleString()}`}
              aria-hidden="true"
            >
              <div
                class="story-bar h-full w-full"
                style={`animation-delay:${index() * 20}ms;background:${
                  index() === props.card.peakHour ? storyPalette.green : "currentColor"
                }`}
              />
            </div>
          )}
        </For>
      </div>
      <div class="story-reveal mt-4 flex items-baseline gap-3" style={reveal(2)}>
        <span class="text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80">
          Peak
        </span>
        <span class="text-4xl font-black uppercase leading-none tracking-tighter">
          {formatHour(props.card.peakHour)}
        </span>
      </div>
      <Show when={props.card.lateNightText}>
        {(text) => (
          <p class="story-reveal mt-3 text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(3)}>
            {text()}
          </p>
        )}
      </Show>
    </div>
  );
}

function StreakCardView(props: { card: StoryCard & { kind: "streak" } }) {
  const isRecord = () => props.card.current >= props.card.longest;
  const blocks = () => Array.from({ length: Math.min(props.card.current, 42) });

  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="inset-x-7 bottom-[6cqw] md:inset-x-10">
        <div class="grid grid-cols-7 gap-[1.5cqw] opacity-90">
          <For each={blocks()}>
            {() => <div class="aspect-square bg-current" />}
          </For>
        </div>
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        LISTENING STREAK
      </div>
      <div class="story-reveal mt-2 flex items-baseline gap-3" style={reveal(1)}>
        <HeroNumber value={props.card.current} />
        <span class="text-lg font-black uppercase tracking-[0.2em] opacity-80">
          {props.card.current === 1 ? "day" : "days"}
        </span>
      </div>
      <p class="story-reveal mt-5 text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(2)}>
        {isRecord()
          ? "you're on your longest streak yet"
          : `your record is ${props.card.longest.toLocaleString()} days`}
      </p>
    </div>
  );
}

function BusiestCardView(props: { card: StoryCard & { kind: "busiest" } }) {
  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="inset-x-7 bottom-[7cqw] md:inset-x-10">
        <div class="grid grid-cols-7 gap-[1.5cqw] opacity-90">
          <For each={calendarCells}>
            {(filled) => (
              <div
                class={`aspect-square ${
                  filled ? "bg-current" : "border-2 border-current"
                }`}
              />
            )}
          </For>
        </div>
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        BUSIEST DAY
      </div>
      <div class="story-reveal mt-3 text-2xl font-black uppercase leading-tight tracking-tighter md:text-3xl" style={reveal(1)}>
        {props.card.date}
      </div>
      <div class="story-reveal mt-2 flex items-baseline gap-3" style={reveal(2)}>
        <HeroNumber value={props.card.plays} />
        <span class="text-lg font-black uppercase tracking-[0.2em] opacity-80">
          plays
        </span>
      </div>
      <Show when={props.card.onePlayText}>
        {(text) => (
          <p class="story-reveal mt-6 border-t-2 border-current/25 pt-4 text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance" style={reveal(3)}>
            {text()}
          </p>
        )}
      </Show>
    </div>
  );
}

function SummaryCardView(props: {
  card: StoryCard & { kind: "summary" };
  onReplay: () => void;
  onShare: () => void;
  copied: boolean;
}) {
  const rows = () => [
    ["TOP ARTIST", props.card.topArtist ?? "—"],
    ["TOP SONG", props.card.topSong ?? "—"],
    ["PLAYS", props.card.plays.toLocaleString()],
    ["HOURS", `${props.card.hours.toFixed(1)}h`],
    ["STREAK", `${props.card.streak.toLocaleString()} days`],
  ] as const;

  return (
    <div class="relative isolate flex h-full flex-col justify-center p-7 md:p-10">
      <Deco class="inset-x-0 bottom-0 h-[3cqh]">
        <ReceiptZigzag />
      </Deco>
      <div class="story-reveal text-[0.7rem] font-black uppercase tracking-[0.25em] opacity-80" style={reveal(0)}>
        YOUR LISTENING RECAP
      </div>
      <dl class="story-reveal mt-6 space-y-2" style={reveal(1)}>
        <For each={rows()}>
          {([label, value]) => (
            <div class="flex items-baseline justify-between gap-4 border-b-2 border-current/25 pb-1.5 text-sm font-bold uppercase tracking-wide">
              <dt class="opacity-60">{label}</dt>
              <dd class="max-w-[60%] truncate text-right">{value}</dd>
            </div>
          )}
        </For>
      </dl>
      <div class="story-reveal mt-7 flex flex-col gap-3" style={reveal(2)}>
        <button
          type="button"
          onClick={props.onReplay}
          class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
        >
          Replay
        </button>
        <button
          type="button"
          onClick={props.onShare}
          class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] bg-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest text-[#f0ede8] transition hover:bg-transparent hover:text-[#0a0a0a]"
        >
          {props.copied ? "Copied" : "Share"}
        </button>
        <a
          href="/"
          class="pointer-events-auto flex min-h-11 items-center justify-center border-[3px] border-[#0a0a0a] px-4 py-3 text-center text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
        >
          Full breakdown →
        </a>
      </div>
    </div>
  );
}

function StoryCardView(props: {
  card: StoryCard;
  index: number;
  count: number;
  snap: boolean;
  direction: 1 | -1;
  onReplay: () => void;
  onShare: () => void;
  copied: boolean;
}) {
  const enterClass = () =>
    props.snap
      ? ""
      : props.direction === 1
        ? "story-card-enter"
        : "story-card-enter--back";

  const content = () => {
    switch (props.card.kind) {
      case "intro":
        return <IntroCardView card={props.card} />;
      case "time":
        return <TimeCardView card={props.card} />;
      case "topArtist":
        return <TopArtistCardView card={props.card} />;
      case "topTrack":
        return <TopTrackCardView card={props.card} />;
      case "hours":
        return <HoursCardView card={props.card} />;
      case "streak":
        return <StreakCardView card={props.card} />;
      case "busiest":
        return <BusiestCardView card={props.card} />;
      case "summary":
        return (
          <SummaryCardView
            card={props.card}
            onReplay={props.onReplay}
            onShare={props.onShare}
            copied={props.copied}
          />
        );
    }
  };

  return (
    <section
      class={`h-full ${enterClass()}`}
      aria-roledescription="slide"
      aria-label={`Card ${props.index + 1} of ${props.count}`}
    >
      {content()}
    </section>
  );
}

/** The full-screen overlay and the phone frame, shared by every state. */
function StoryFrame(props: {
  background: string;
  text: string;
  paused: boolean;
  children: JSX.Element;
}) {
  const ink = () => props.background === storyInk;

  return (
    <div class="fixed inset-0 z-[100] flex items-center justify-center bg-[#0a0a0a] p-0 sm:p-6">
      <div
        class={`story-frame relative flex flex-col overflow-hidden ${
          ink() ? "story-frame--ink" : ""
        } ${props.paused ? "story-paused" : ""}`}
        style={`background:${props.background};color:${props.text};padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)`}
      >
        {props.children}
      </div>
    </div>
  );
}

function StoryLoading() {
  return (
    <div class="flex h-full flex-col items-center justify-center gap-5 p-8">
      <div class="insight-vinyl h-24 w-24 rounded-full border-4 border-[#0a0a0a] bg-[#0a0a0a]">
        <div class="flex h-full w-full items-center justify-center">
          <div class="h-8 w-8 rounded-full border-[3px] border-[#0a0a0a] bg-[#1DB954]" />
        </div>
      </div>
      <p class="text-xs font-black uppercase tracking-[0.25em] opacity-70">
        Loading your story_
      </p>
    </div>
  );
}

function StoryProblem(props: { message: string | null; onRetry: () => void }) {
  return (
    <div class="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <p class="text-3xl font-black uppercase leading-none tracking-tighter">
        No story to tell
      </p>
      <p class="max-w-[26ch] text-sm font-bold uppercase leading-6 tracking-wide opacity-80">
        {props.message ?? "We could not load your listening insights yet."}
      </p>
      <div class="mt-2 flex flex-col gap-3">
        <button
          type="button"
          onClick={props.onRetry}
          class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] bg-[#0a0a0a] px-5 py-3 text-xs font-black uppercase tracking-widest text-[#f0ede8] transition hover:bg-transparent hover:text-[#0a0a0a]"
        >
          Try again
        </button>
        <a
          href="/"
          class="pointer-events-auto flex min-h-11 items-center justify-center border-[3px] border-[#0a0a0a] px-5 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
        >
          Back to dashboard
        </a>
      </div>
    </div>
  );
}

/** The empty-but-loaded state: no listens in the chosen range. */
function StoryEmpty(props: { rangeLabel: string; preview: boolean }) {
  const href = (range: string) =>
    `/story?range=${range}${props.preview ? "&preview=1" : ""}`;

  return (
    <div class="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <p class="text-3xl font-black uppercase leading-none tracking-tighter">
        No listens in this range yet
      </p>
      <p class="max-w-[26ch] text-sm font-bold uppercase leading-6 tracking-wide opacity-80 text-balance">
        {props.rangeLabel} has no plays. Try a longer range to find a story.
      </p>
      <div class="mt-2 flex flex-col gap-3">
        <div class="flex flex-wrap justify-center gap-2">
          <a
            href={href("week")}
            class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            Last 7 days
          </a>
          <a
            href={href("month")}
            class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            Last 30 days
          </a>
          <a
            href={href("sixMonths")}
            class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            Last 6 months
          </a>
          <a
            href={href("all")}
            class="pointer-events-auto min-h-11 border-[3px] border-[#0a0a0a] px-4 py-3 text-xs font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
          >
            All time
          </a>
        </div>
        <a
          href="/"
          class="pointer-events-auto flex min-h-11 items-center justify-center border-[3px] border-[#0a0a0a] bg-[#0a0a0a] px-5 py-3 text-xs font-black uppercase tracking-widest text-[#f0ede8] transition hover:bg-transparent hover:text-[#0a0a0a]"
        >
          Back to dashboard
        </a>
      </div>
    </div>
  );
}

export default function StoryPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams<{ range?: string; preview?: string }>();

  const range = () => parseRange(searchParams.range ?? null);
  const preview = () => searchParams.preview === "1";
  const rangeLabel = () => storyRangeLabel(range());

  const [data, setData] = createSignal<ListeningInsights | null>(
    preview() ? createPreviewInsights() : null,
  );
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(!preview());
  const [copied, setCopied] = createSignal(false);
  const [snap, setSnap] = createSignal(false);
  const [holding, setHolding] = createSignal(false);
  const [documentHidden, setDocumentHidden] = createSignal(false);

  const load = async (nextRange: InsightsRange) => {
    if (preview()) return;
    setLoading(true);
    setError(null);

    try {
      const result = await accountApi.insights({
        tzOffset: browserTimezoneOffset(),
        range: nextRange,
        fromMs: null,
        toMs: null,
      });
      setData(result);
    } catch (cause) {
      // A 401 clears the session in `runApi` and the layout redirects to
      // login, so the story must not paint the raw failure first. Leaving
      // `error` unset lets the redirect happen cleanly.
      if (cause instanceof SpotifyUnauthenticatedError) return;

      setError(errorMessage(cause));
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  // Reload whenever the range (or preview flag) changes in the URL, so the
  // empty state's range links actually fetch the newly chosen range.
  createEffect(
    () => ({ nextRange: range(), isPreview: preview() }),
    ({ nextRange, isPreview }) => {
      if (isPreview) return;

      void load(nextRange);
    },
  );

  const cards = createMemo<StoryCard[]>(() => {
    const insights = data();

    return insights && insights.totals.listens > 0
      ? buildStoryCards(insights, range())
      : [];
  });

  const [nav, setNav] = createSignal(initialStoryNav(cards().length));

  createEffect(
    () => cards().length,
    (count) => {
      setNav(initialStoryNav(count));
    },
  );

  const activeCard = (): StoryCard | undefined => cards()[nav().index];
  const cardKey = () => `${nav().index}:${nav().revision}`;
  const ready = () => cards().length > 0;
  const isLast = () => nav().index >= cards().length - 1;
  const paused = () => nav().paused || documentHidden() || holding();

  // Loaded successfully but the range holds no listens: a distinct, friendly
  // state from a failure, with a path to other ranges or back to the dashboard.
  const empty = () => data() !== null && error() === null;

  // What the pause button reports. The hold is momentary, so it never changes
  // the button; only the user's toggle and the document being hidden do.
  const pausedNow = () => nav().paused || documentHidden();

  const goNext = (nextSnap: boolean) => {
    setSnap(nextSnap);
    setNav((state) => storyNavReducer(state, { type: "next" }));
  };

  const goPrev = (nextSnap: boolean) => {
    setSnap(nextSnap);
    setNav((state) => storyNavReducer(state, { type: "prev" }));
  };

  // Act on the state the button reports, so a click always lands in the
  // opposite state: pausing a playing story, or resuming one paused by the
  // toggle or by the document being hidden.
  const togglePause = () =>
    setNav((state) =>
      storyNavReducer(state, { type: pausedNow() ? "resume" : "pause" }),
    );

  const close = () => navigate("/");

  // Auto-advance runs on a JS timer rather than the progress bar's
  // `animationend`. That event also fires when an animation is interrupted or
  // forced to finish (a reduced-motion toggle, a hidden tab, a DevTools
  // animation freeze), and relying on it cascades the story forward: each
  // spurious end advances a card, whose fresh progress animation ends just as
  // immediately, running the whole story to its summary in a blink. The CSS
  // fill below stays purely decorative and shares `paused()`, so the two
  // clocks cannot drift apart.
  let advanceTimer: ReturnType<typeof setTimeout> | undefined;
  let advanceStartedAt = 0;
  let advanceRemaining = CARD_DURATION_MS;

  const clearAdvanceTimer = () => {
    if (advanceTimer !== undefined) clearTimeout(advanceTimer);
    advanceTimer = undefined;
  };

  const armAdvance = () => {
    clearAdvanceTimer();
    if (untrack(() => paused() || isLast())) return;

    advanceStartedAt = performance.now();
    advanceTimer = setTimeout(() => {
      advanceTimer = undefined;
      if (untrack(() => !paused() && !isLast())) goNext(false);
    }, advanceRemaining);
  };

  // A fresh card restarts the countdown from zero, as does the story becoming
  // ready (the loading state parks on a single placeholder card with no timer).
  createEffect(
    () => ({ revision: nav().revision, count: cards().length }),
    () => {
      advanceRemaining = CARD_DURATION_MS;
      armAdvance();
    },
  );

  // Pausing freezes the countdown; resuming continues from where it stopped.
  createEffect(
    () => paused(),
    (isPaused) => {
      if (isPaused) {
        if (advanceTimer !== undefined) {
          advanceRemaining = Math.max(
            0,
            advanceRemaining - (performance.now() - advanceStartedAt),
          );
          clearAdvanceTimer();
        }
      } else {
        armAdvance();
      }
    },
  );

  // Hold-to-pause: a press that outlasts 150ms pauses; releasing resumes and
  // must not fire the navigation the release would otherwise trigger.
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let suppressClick = false;

  const onCardPointerDown = () => {
    suppressClick = false;
    if (holdTimer !== undefined) clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      setHolding(true);
      suppressClick = true;
    }, 150);
  };

  const navClick = (action: "next" | "prev") => {
    if (suppressClick) {
      suppressClick = false;

      return;
    }

    if (action === "next") goNext(false);
    else goPrev(false);
  };

  const resetHold = () => {
    if (holdTimer !== undefined) clearTimeout(holdTimer);
    holdTimer = undefined;
    setHolding(false);
  };

  const onVisibility = () => setDocumentHidden(document.hidden);

  onSettled(() => {
    window.addEventListener("pointerup", resetHold);
    window.addEventListener("pointercancel", resetHold);
    document.addEventListener("visibilitychange", onVisibility);
    setDocumentHidden(document.hidden);

    return () => {
      clearAdvanceTimer();
      window.removeEventListener("pointerup", resetHold);
      window.removeEventListener("pointercancel", resetHold);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  // Preload the next cards' cover art so a top-track card appears instantly.
  createEffect(
    () => nav().index,
    (index) => {
      for (const card of cards().slice(index + 1, index + 3)) {
        if (card.kind === "topTrack" && card.imageUrl) {
          new Image().src = card.imageUrl;
        }
      }
    },
  );

  // Focus management and the dialog keyboard surface.
  let frameRef: HTMLDivElement | undefined;
  let closeRef: HTMLButtonElement | undefined;
  let previouslyFocused: HTMLElement | null = null;

  onSettled(() => {
    previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef?.focus();

    return () => previouslyFocused?.focus();
  });

  // The loading fallback's close button unmounts when the story becomes
  // ready, so the fresh close button must take focus back after that swap.
  createEffect(
    () => ready(),
    (readyNow) => {
      if (readyNow) closeRef?.focus();
    },
  );

  const trapFocus = (event: KeyboardEvent) => {
    if (!frameRef) return;

    const focusable = Array.from(
      frameRef.querySelectorAll<HTMLElement>(FOCUSABLE),
    ).filter(
      (element) =>
        !element.hasAttribute("disabled") &&
        element.getAttribute("aria-hidden") !== "true",
    );
    const first = focusable.at(0);
    const last = focusable.at(-1);
    const active = document.activeElement;

    if (!first || !last) return;

    if (event.shiftKey) {
      if (active === first || !frameRef.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !frameRef.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat) return;

    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        goNext(true);
        break;
      case "ArrowLeft":
        event.preventDefault();
        goPrev(true);
        break;
      case "Escape":
        event.preventDefault();
        close();
        break;
      case "p":
      case "P":
        event.preventDefault();
        togglePause();
        break;
      case " ": {
        const target = event.target;

        if (
          target instanceof HTMLElement &&
          (target.tagName === "BUTTON" || target.tagName === "A")
        ) {
          return;
        }

        event.preventDefault();
        togglePause();
        break;
      }
      case "Tab":
        trapFocus(event);
        break;
    }
  };

  const share = async () => {
    const card = activeCard();

    if (!card || card.kind !== "summary") return;

    const text = [
      "My Spotistats story",
      `${card.plays.toLocaleString()} plays`,
      card.topArtist ? `top artist: ${card.topArtist}` : null,
      card.topSong ? `top song: ${card.topSong}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const url = typeof window === "undefined" ? "" : window.location.href;

    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "Spotistats", text, url });
      } catch {
        // The user dismissed the share sheet; nothing to do.
      }

      return;
    }

    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable; the button simply does nothing further.
    }
  };

  const replay = () =>
    setNav((state) => storyNavReducer(state, { type: "replay" }));

  const frameBackground = () => activeCard()?.background ?? storyPaper;
  const frameText = () => activeCard()?.text ?? storyInk;

  return (
    <StoryFrame
      background={frameBackground()}
      text={frameText()}
      paused={paused()}
    >
      <div
        ref={(el) => (frameRef = el)}
        role="dialog"
        aria-modal="true"
        aria-label="Your listening story"
        class="flex h-full flex-col"
        onKeyDown={onKeyDown}
      >
        <Show when={ready()}>
          <div class="px-4 pt-4 sm:px-5">
            <Show when={cardKey()} keyed>
              {(_key) => (
                <div class="story-progress" aria-hidden="true">
                  <For each={cards()}>
                    {(_card, index) => {
                      const state =
                        index() < nav().index ||
                        (index() === nav().index && isLast())
                          ? "done"
                          : index() === nav().index
                            ? "active"
                            : "empty";

                      return (
                        <div class="story-progress-segment">
                          <div class="story-progress-track" />
                          <div
                            class={`story-progress-fill ${
                              state === "active"
                                ? "story-progress-fill--active"
                                : state === "done"
                                  ? "story-progress-fill--done"
                                  : ""
                            }`}
                          />
                        </div>
                      );
                    }}
                  </For>
                </div>
              )}
            </Show>
          </div>

          <div class="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <span class="text-[0.6rem] font-black uppercase tracking-[0.2em] opacity-80">
              {rangeLabel()}
            </span>
            <div class="flex flex-row-reverse items-center gap-2">
              <button
                ref={(el) => (closeRef = el)}
                type="button"
                aria-label="Close story"
                onClick={close}
                class="flex h-11 w-11 items-center justify-center border-[3px] border-current text-sm font-black"
              >
                ✕
              </button>
              <button
                type="button"
                aria-pressed={pausedNow() ? "true" : "false"}
                aria-label={pausedNow() ? "Play" : "Pause"}
                onClick={togglePause}
                class="flex h-11 w-11 items-center justify-center border-[3px] border-current text-sm font-black"
              >
                {pausedNow() ? "▶" : "⏸"}
              </button>
            </div>
          </div>
        </Show>

        <Show
          when={ready()}
          fallback={
            <div class="relative flex flex-1 flex-col">
              <div class="flex justify-end px-4 pt-4 sm:px-5">
                <button
                  ref={(el) => (closeRef = el)}
                  type="button"
                  aria-label="Close story"
                  onClick={close}
                  class="flex h-11 w-11 items-center justify-center border-[3px] border-current text-sm font-black"
                >
                  ✕
                </button>
              </div>
              <div class="relative flex flex-1 items-center justify-center">
                <Show when={loading()}>
                  <StoryLoading />
                </Show>
                <Show when={!loading() && empty()}>
                  <StoryEmpty rangeLabel={rangeLabel()} preview={preview()} />
                </Show>
                <Show when={!loading() && !empty()}>
                  <StoryProblem
                    message={error()}
                    onRetry={() => void load(range())}
                  />
                </Show>
              </div>
            </div>
          }
        >
          <div
            class="relative flex-1 overflow-hidden"
            onPointerDown={onCardPointerDown}
          >
            <button
              type="button"
              tabindex="-1"
              aria-label="Previous"
              onClick={() => navClick("prev")}
              class="story-nav-button absolute inset-y-0 left-0 w-[35%]"
            />
            <button
              type="button"
              tabindex="-1"
              aria-label="Next"
              onClick={() => navClick("next")}
              class="story-nav-button absolute inset-y-0 right-0 w-[65%]"
            />
            <div class="pointer-events-none relative z-10 h-full">
              <Show when={cardKey()} keyed>
                {(_key) => {
                  const card = activeCard();

                  return card ? (
                    <StoryCardView
                      card={card}
                      index={nav().index}
                      count={cards().length}
                      snap={snap()}
                      direction={nav().direction}
                      onReplay={replay}
                      onShare={() => void share()}
                      copied={copied()}
                    />
                  ) : null;
                }}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </StoryFrame>
  );
}
