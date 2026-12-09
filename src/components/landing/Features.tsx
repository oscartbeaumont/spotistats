import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Bars } from "~/ui/Bars";

import { CheckIcon, ClockIcon, PlayIcon } from "./Icons";

const month = [
  42, 51, 60, 71, 48, 66, 80, 52, 61, 74, 44, 58, 69, 83, 55, 47, 63, 76, 49,
  68, 81, 57, 46, 65, 79, 54, 62, 73, 59, 70,
];

const previousMonth = [
  38, 47, 55, 62, 51, 58, 66, 60, 49, 57, 63, 52, 60, 68, 58, 50, 55, 64, 59,
  62, 70, 54, 51, 60, 67, 56, 58, 65, 61, 64,
];

const topTracks = [
  { rank: "1", name: "Neon Hours", gradient: "from-[#F2A65A] to-[#7B3F61]" },
  { rank: "2", name: "Paper Satellites", gradient: "from-[#8FB8A8] to-[#31564C]" },
  { rank: "3", name: "Soft Static", gradient: "from-[#B9A7FF] to-[#4B3A8C]" },
];

const libraryRows = [
  { name: "Liked songs", tracks: "1,204 tracks", checked: true },
  { name: "Late night drives", tracks: "86 tracks", checked: true },
  { name: "Gym, but sad", tracks: "42 tracks", checked: false },
];

const weeks = [38, 52, 44, 68, 58, 82];

function FeatureCard(props: {
  tone?: "surface" | "coral" | "lilac" | "butter" | "ink";
  title: string;
  copy: string;
  /** The daily chart reads title first, then the bars; the others invert it. */
  textFirst?: boolean;
  class?: string;
  children?: JSX.Element;
}) {
  const tones = {
    surface: "bg-surface text-ink",
    coral: "bg-coral text-ink",
    lilac: "bg-lilac text-ink",
    butter: "bg-butter text-ink",
    ink: "bg-ink text-white",
  } as const;

  const text = (
    <div>
      <h3 class="text-[1.625rem] font-bold leading-[1.08] tracking-[-0.035em]">
        {props.title}
      </h3>
      <p
        class={`mt-2 max-w-[46ch] text-[0.9375rem] leading-[1.45] ${
          props.tone === "ink" ? "text-white/70" : "text-ink/70"
        }`}
      >
        {props.copy}
      </p>
    </div>
  );

  return (
    <section
      class={`reveal flex min-w-0 flex-col justify-between gap-6 rounded-tile p-7 ${tones[props.tone ?? "surface"]} ${props.class ?? ""}`}
    >
      {props.textFirst === true ? text : props.children}
      {props.textFirst === true ? props.children : text}
    </section>
  );
}

function DailyCard() {
  return (
    <FeatureCard
      title="Every day, compared"
      copy="See how this month stacks up against the last, with your busiest days and peak hours called out."
      textFirst
      class="md:order-1 md:col-span-2 xl:order-none xl:col-span-1 xl:h-full"
    >
      <Bars
        values={month}
        previous={previousMonth}
        highlight={12}
        height={162}
        label="Daily listens this month, compared with last month"
        class="mt-auto"
      />
    </FeatureCard>
  );
}

function StoryCard() {
  return (
    <FeatureCard
      tone="coral"
      title="Your month, as a story"
      copy="Tap play for a full-screen recap of any month or week. Made to share."
      class="md:order-2 xl:order-none"
    >
      <span class="grid size-16 place-items-center rounded-pill bg-ink text-white">
        <PlayIcon class="ml-0.5 size-6" />
      </span>
    </FeatureCard>
  );
}

function TopMusicCard() {
  return (
    <FeatureCard
      tone="lilac"
      title="Top music, any range"
      copy="Tracks, artists and albums over a week, six months or all time."
      class="md:order-3 xl:order-none"
    >
      <ol class="grid gap-2.5">
        <For each={topTracks}>
          {(track) => (
            <li class="flex items-center gap-2.5">
              <span class="w-3.5 text-[1rem] font-bold">{track.rank}</span>
              <span
                aria-hidden="true"
                class={`size-8 shrink-0 rounded-[6px] bg-linear-to-br ${track.gradient}`}
              />
              <span class="truncate text-[0.9375rem] font-semibold">{track.name}</span>
            </li>
          )}
        </For>
      </ol>
    </FeatureCard>
  );
}

function YearCard() {
  return (
    <FeatureCard
      tone="butter"
      title="A year, not a highlight reel"
      copy="Weekly stats, monthly stories and all-time totals, kept for as long as you listen."
      class="md:order-1 xl:order-none"
    >
      <ClockIcon class="size-10" />
    </FeatureCard>
  );
}

function LibraryCard() {
  return (
    <FeatureCard
      title="Back up your library"
      copy="Export any playlist, or your whole listening history, as CSV or JSON. Your data, in a file you keep."
      class="md:order-3 md:col-span-2 xl:order-none xl:col-span-1"
    >
      <ul class="grid">
        <For each={libraryRows}>
          {(row, index) => (
            <li
              class={`flex items-center gap-3 py-2.5 ${
                index() < libraryRows.length - 1 ? "border-b border-line" : ""
              }`}
            >
              <span
                aria-hidden="true"
                class={`grid size-5 place-items-center rounded-[6px] border ${
                  row.checked
                    ? "border-ink bg-ink text-white"
                    : "border-line bg-surface text-transparent"
                }`}
              >
                <CheckIcon class="size-3.5" />
              </span>
              <span class="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">
                {row.name}
              </span>
              <span class="shrink-0 text-small text-mute">{row.tracks}</span>
            </li>
          )}
        </For>
      </ul>
    </FeatureCard>
  );
}

function WeeklyCard() {
  return (
    <FeatureCard
      tone="ink"
      title="Week by week"
      copy="Step through every week you've listened, with a recap for each one."
      class="md:order-2 xl:order-none"
    >
      <div aria-hidden="true" class="flex h-[90px] items-end gap-1.5">
        <For each={weeks}>
          {(height, index) => (
            <span
              class={`flex-1 rounded-[4px] ${
                index() === weeks.length - 1 ? "bg-butter" : "bg-white/15"
              }`}
              style={{ height: `${height}%` }}
            />
          )}
        </For>
      </div>
    </FeatureCard>
  );
}

/** The "What you get" bento. */
export function Features() {
  return (
    <section id="features" class="mx-auto w-full max-w-[1440px] px-page pt-20 md:pt-28">
      <div class="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
        <div class="max-w-[760px]">
          <p class="font-mono text-small text-cobalt">What you get</p>
          <h2 class="mt-3 text-h2 text-ink">
            Everything your streaming app forgets, on one page.
          </h2>
        </div>
        <p class="max-w-[380px] text-[1.0625rem] leading-[1.5] text-mute">
          Stats that compare, explain and keep going for as long as you listen.
          Not just one recap a year.
        </p>
      </div>

      <div class="mt-10 grid gap-4 md:grid-cols-2 xl:h-[372px] xl:grid-cols-[1.8fr_1fr_1fr]">
        <DailyCard />
        <StoryCard />
        <TopMusicCard />
      </div>

      <div class="mt-4 grid gap-4 md:grid-cols-2 xl:h-[300px] xl:grid-cols-[1fr_1.8fr_1fr]">
        <YearCard />
        <LibraryCard />
        <WeeklyCard />
      </div>
    </section>
  );
}
