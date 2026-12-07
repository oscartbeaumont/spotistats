import type { JSX } from "@solidjs/web";
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/solid/progress";
import { createMemo, For, Show } from "solid-js";

import type {
  InsightsRange,
  ListeningInsights as ListeningInsightsData,
} from "~/api";
import { capture } from "~/client/analytics";
import { AnimatedNumber } from "~/components/AnimatedNumber";
import { CoverImage } from "~/components/CoverImage";
import { formatDate } from "~/lib/format";
import {
  busiestIndex,
  formatDay,
  formatDayShort,
  formatHour,
  formatListeningTime,
  formatMonth,
  listeningHours,
  percentage,
  weekdayNames,
} from "~/lib/insights";
import { externalHref } from "~/lib/url";
import { Alert } from "~/ui/Alert";
import { Button, buttonClass } from "~/ui/Button";

function StatCard(props: {
  label: string;
  value: JSX.Element;
  detail: string;
  accent?: boolean;
  delay: number;
}) {
  return (
    <div
      class={`insight-rise card ${props.accent ? "card-accent" : ""}`}
      style={`animation-delay:${props.delay}ms`}
    >
      <div
        class={`eyebrow mb-3 ${props.accent ? "text-[var(--ink)]" : ""}`}
      >
        {props.label}
      </div>
      <div class="text-display-sm font-black uppercase leading-none tracking-tighter [overflow-wrap:anywhere]">
        {props.value}
      </div>
      <p
        class={`prose mt-3 text-xs [overflow-wrap:anywhere] ${props.accent ? "text-[var(--ink)]" : ""}`}
      >
        {props.detail}
      </p>
    </div>
  );
}

function BucketChart(props: {
  label: string;
  values: ReadonlyArray<number>;
  labels: (index: number) => string;
  highlight?: number | null;
}) {
  const max = () => Math.max(1, ...props.values);

  return (
    <figure aria-label={props.label}>
      <div
        class="flex h-36 items-end gap-[3px] border-b-4 border-[var(--ink)] pb-1"
        role="img"
        aria-label={props.label}
      >
        <For each={props.values}>
          {(count, index) => (
            <div
              class="relative flex-1"
              style={`height:${Math.max(2, (count / max()) * 100)}%`}
              title={`${props.labels(index())}: ${count.toLocaleString()}`}
              aria-hidden="true"
            >
              <div
                class={`insight-bar h-full w-full origin-bottom ${
                  index() === props.highlight
                    ? "bg-[var(--green)]"
                    : "bg-[var(--ink)]"
                }`}
                style={`animation-delay:${index() * 24}ms`}
              />
            </div>
          )}
        </For>
      </div>
      <div class="meta mt-2 flex justify-between text-[0.6rem]">
        <span>{props.labels(0)}</span>
        <span>{props.labels(Math.floor(props.values.length / 2))}</span>
        <span>{props.labels(props.values.length - 1)}</span>
      </div>
    </figure>
  );
}

/**
 * Two series over the same buckets: plays as bars and listening time as a
 * line. A month with more plays but a shorter line is a month of shorter
 * tracks, not of less listening.
 */
function TimeVsPlaysChart(props: {
  label: string;
  buckets: ReadonlyArray<{ listens: number; listeningMs: number }>;
  labels: (index: number) => string;
}) {
  const maxListens = () =>
    Math.max(1, ...props.buckets.map((bucket) => bucket.listens));
  const maxMs = () =>
    Math.max(1, ...props.buckets.map((bucket) => bucket.listeningMs));
  const lastIndex = () => Math.max(1, props.buckets.length - 1);

  const xPercent = (index: number) =>
    props.buckets.length === 1 ? 50 : (index / lastIndex()) * 100;

  const yPercent = (listeningMs: number) => 100 - (listeningMs / maxMs()) * 100;

  const points = () =>
    props.buckets
      .map((bucket, index) => `${xPercent(index)},${yPercent(bucket.listeningMs)}`)
      .join(" ");

  return (
    <figure aria-label={props.label}>
      <div class="relative h-40 border-b-4 border-[var(--ink)]">
        <div class="flex h-full items-end gap-[3px]">
          <For each={props.buckets}>
            {(bucket, index) => (
              <div
                class="relative flex-1"
                style={`height:${Math.max(2, (bucket.listens / maxListens()) * 100)}%`}
                title={`${props.labels(index())}: ${bucket.listens.toLocaleString()} plays, ${formatListeningTime(bucket.listeningMs)}`}
                aria-hidden="true"
              >
                <div
                  class="insight-bar h-full w-full origin-bottom bg-[var(--ink)]"
                  style={`animation-delay:${index() * 24}ms`}
                />
              </div>
            )}
          </For>
        </div>
        <svg
          class="pointer-events-none absolute inset-0 h-full w-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={points()}
            fill="none"
            stroke="var(--green)"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <For each={props.buckets}>
          {(bucket, index) => (
            <span
              class="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 border border-[var(--ink)] bg-[var(--green)]"
              style={`left:${xPercent(index())}%;top:${yPercent(bucket.listeningMs)}%`}
              aria-hidden="true"
            />
          )}
        </For>
      </div>
      <div class="meta mt-2 flex justify-between text-[0.6rem]">
        <span>{props.labels(0)}</span>
        <span>{props.labels(Math.floor(props.buckets.length / 2))}</span>
        <span>{props.labels(props.buckets.length - 1)}</span>
      </div>
    </figure>
  );
}

function OverviewStatCards(props: { data: ListeningInsightsData }) {
  const averagePerDay = () =>
    props.data.totals.activeDays === 0
      ? 0
      : Math.round(props.data.totals.listens / props.data.totals.activeDays);

  return (
    <section class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <StatCard
        label="Listens tracked"
        value={<AnimatedNumber value={props.data.totals.listens} />}
        detail={`Across ${props.data.totals.activeDays.toLocaleString()} active days — about ${averagePerDay()} a day.`}
        delay={0}
        accent
      />
      <StatCard
        label="Time with music"
        value={
          <AnimatedNumber
            value={listeningHours(props.data.totals.listeningMs)}
            format={(value) => `${value.toFixed(1)}h`}
          />
        }
        detail={`${formatListeningTime(props.data.totals.listeningMs)} of tracks, counted at full length — skips included.`}
        delay={80}
      />
      <StatCard
        label="Artists"
        value={<AnimatedNumber value={props.data.totals.artists} />}
        detail={`${props.data.totals.tracks.toLocaleString()} different tracks, including features.`}
        delay={160}
      />
      <StatCard
        label="Listening streak"
        value={`${props.data.streak.current} ${props.data.streak.current === 1 ? "day" : "days"}`}
        detail={
          props.data.streak.longest > props.data.streak.current
            ? `Your record is ${props.data.streak.longest} days, ending ${formatDay(props.data.streak.longestEndedOn ?? "")}.`
            : "Keep it going: a listen a day keeps the record alive."
        }
        delay={240}
      />
    </section>
  );
}

function ListeningHoursSection(props: { data: ListeningInsightsData }) {
  const busiestHour = () => busiestIndex(props.data.hours);
  const busiestWeekday = () => busiestIndex(props.data.weekdays);

  const peak = createMemo(() => {
    const hour = busiestHour();

    return hour === null ? null : { hour, listens: props.data.hours[hour] ?? 0 };
  });

  const lateNightShare = () =>
    percentage(props.data.lateNightListens, props.data.totals.listens);

  return (
    <section class="card grid grid-cols-1 gap-6 md:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,26rem)]">
      <div>
        <div class="mb-1 flex items-baseline justify-between gap-4">
          <h3 class="text-xl font-black uppercase tracking-tight">
            When you listen
          </h3>
          <span class="meta">Local time</span>
        </div>
        <p class="prose mb-5 max-w-xl text-xs">
          Every hour of the day, stacked. Your peak is{" "}
          <Show when={peak()} fallback="still loading">
            {(value) => (
              <strong class="text-[var(--ink)]">
                {formatHour(value().hour)} with{" "}
                {value().listens.toLocaleString()} listens
              </strong>
            )}
          </Show>
          .
        </p>
        <BucketChart
          label="Listens by local hour of day"
          values={props.data.hours}
          labels={(index) => formatHour(index)}
          highlight={busiestHour()}
        />
      </div>
      <div class="grid grid-cols-1 content-start gap-4">
        <div class="card-sm card-warn">
          <div class="eyebrow mb-2">Night owl index</div>
          <p class="text-3xl font-black uppercase leading-none tracking-tighter">
            {lateNightShare()}%
          </p>
          <p class="mt-2 text-xs leading-6">
            of listens happen after 10pm, when the day is finally yours.
          </p>
        </div>
        <div class="card-sm">
          <div class="eyebrow mb-2">Favourite day</div>
          <p class="text-3xl font-black uppercase leading-none tracking-tighter">
            {busiestWeekday() === null
              ? "—"
              : weekdayNames[busiestWeekday() ?? 0]}
          </p>
          <p class="prose mt-2 text-xs">
            {(props.data.weekdays[busiestWeekday() ?? 0] ?? 0).toLocaleString()}{" "}
            listens on your busiest weekday.
          </p>
        </div>
      </div>
    </section>
  );
}

function TimeVsPlaysSection(props: { data: ListeningInsightsData }) {
  const trendUnitLabel = () => (props.data.trendUnit === "day" ? "day" : "month");

  const averageTrackTime = () =>
    props.data.totals.listens === 0
      ? "—"
      : formatListeningTime(
          props.data.totals.listeningMs / props.data.totals.listens,
        );

  return (
    <section class="card md:p-8">
      <div class="mb-1 flex flex-wrap items-baseline justify-between gap-4">
        <h3 class="text-xl font-black uppercase tracking-tight">
          Time vs plays
        </h3>
        <span class="meta flex flex-wrap items-center gap-4 text-[0.6rem]">
          <span class="flex items-center gap-2">
            <span class="inline-block h-3 w-3 border-[2px] border-[var(--ink)] bg-[var(--ink)]" />
            Plays
          </span>
          <span class="flex items-center gap-2">
            <span class="inline-block h-[3px] w-5 bg-[var(--green)]" />
            Hours
          </span>
        </span>
      </div>
      <p class="prose mb-5 max-w-2xl text-xs">
        Plays per {trendUnitLabel()} as bars, listening time as the green line.
        They usually rise and fall together; when they drift apart, your{" "}
        {trendUnitLabel()}s got shorter or longer tracks. You average{" "}
        <strong class="text-[var(--ink)]">{averageTrackTime()}</strong> a track.
      </p>
      <Show
        when={props.data.trend.length > 0}
        fallback={
          <Alert tone="info" class="border-dashed">
            No history in this range.
          </Alert>
        }
      >
        <TimeVsPlaysChart
          label={`Plays and listening time by ${props.data.trendUnit}`}
          buckets={props.data.trend}
          labels={(index) => {
            const bucket = props.data.trend[index]?.bucket ?? "";

            return props.data.trendUnit === "day"
              ? formatDayShort(bucket)
              : formatMonth(bucket);
          }}
        />
      </Show>
    </section>
  );
}

function TrendSection(props: { data: ListeningInsightsData }) {
  return (
    <div class="card">
      <div class="mb-1 flex items-baseline justify-between gap-4">
        <h3 class="text-xl font-black uppercase tracking-tight">
          Listening over time
        </h3>
        <span class="meta">
          {props.data.trendUnit === "day" ? "Daily" : "Monthly"}
        </span>
      </div>
      <p class="prose mb-5 text-xs">
        {props.data.trendUnit === "day"
          ? "Plays per day in this range. Quiet days stay visible so gaps are honest."
          : "Plays per month in this range. Bars are relative, so a quiet month still reads at a glance."}
      </p>
      <Show
        when={props.data.trend.length > 0}
        fallback={
          <Alert tone="info" class="border-dashed">
            No history in this range.
          </Alert>
        }
      >
        <BucketChart
          label={`Listens by ${props.data.trendUnit}`}
          values={props.data.trend.map((bucket) => bucket.listens)}
          labels={(index) => {
            const bucket = props.data.trend[index]?.bucket ?? "";

            return props.data.trendUnit === "day"
              ? formatDayShort(bucket)
              : formatMonth(bucket);
          }}
        />
      </Show>
    </div>
  );
}

function OnRepeatSection(props: { data: ListeningInsightsData }) {
  return (
    <div class="card">
      <div class="mb-1 flex items-baseline justify-between gap-4">
        <h3 class="text-xl font-black uppercase tracking-tight">On repeat</h3>
        <span class="meta">Top artists</span>
      </div>
      <p class="prose mb-5 text-xs">
        Your most-played artists, with featured credits included.
      </p>
      <Show
        when={props.data.topArtists.length > 0}
        fallback={
          <Alert tone="info" class="border-dashed">
            No artists in this range.
          </Alert>
        }
      >
        <For each={props.data.topArtists}>
          {(artist, index) => (
            <div class="mb-4 last:mb-0">
              <div class="mb-1 flex items-baseline justify-between gap-4">
                <span class="min-w-0 flex-1 truncate text-sm font-black uppercase tracking-tight">
                  <span class="mr-2 opacity-60">{index() + 1}</span>
                  {artist.name}
                </span>
                <span class="meta shrink-0">
                  {artist.listens.toLocaleString()} plays
                </span>
              </div>
              <Progress
                aria-label={`${artist.name}: ${artist.listens.toLocaleString()} plays`}
                value={Math.max(
                  4,
                  (artist.listens / (props.data.topArtists[0]?.listens ?? 1)) * 100,
                )}
              >
                <ProgressTrack>
                  <ProgressIndicator />
                </ProgressTrack>
              </Progress>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}

function MostPlayedSection(props: { data: ListeningInsightsData }) {
  const topTrack = () => props.data.topTracks[0];

  const repeatShare = () =>
    percentage(topTrack()?.listens ?? 0, props.data.totals.listens);

  return (
    <section class="card">
      <div class="mb-1 flex items-baseline justify-between gap-4">
        <h3 class="text-xl font-black uppercase tracking-tight">
          Most played tracks
        </h3>
        <span class="meta">Top 5</span>
      </div>
      <p class="prose mb-5 text-xs [overflow-wrap:anywhere]">
        {topTrack()
          ? `${topTrack()?.name} makes up ${repeatShare()}% of plays in this range.`
          : "No tracks in this range."}
      </p>
      <Show
        when={props.data.topTracks.length > 0}
        fallback={
          <Alert tone="info" class="border-dashed">
            No tracks in this range.
          </Alert>
        }
      >
        <For each={props.data.topTracks}>
          {(track, index) => (
            <a
              href={externalHref(track.externalUrl) ?? "#"}
              target="_blank"
              rel="noopener"
              onClick={() =>
                capture("spotify_item_opened", {
                  kind: "track",
                  surface: "insights",
                })
              }
              class="row-link insight-rise"
              style={`animation-delay:${index() * 60}ms`}
            >
              <span class="w-7 shrink-0 text-lg font-black opacity-60">
                {index() + 1}
              </span>
              <CoverImage
                src={track.imageUrl}
                alt={track.name}
                class="h-12 w-12 shrink-0 border-2 border-[var(--ink)] object-cover"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-black uppercase tracking-tight">
                  {track.name}
                </p>
                <p class="mt-0.5 truncate text-xs opacity-70">
                  {track.artistNames}
                </p>
              </div>
              <div class="shrink-0 text-right">
                <p class="text-sm font-black">{track.listens.toLocaleString()}</p>
                <p class="meta text-[0.6rem]">plays</p>
              </div>
            </a>
          )}
        </For>
      </Show>
    </section>
  );
}

function LongTailStatCards(props: { data: ListeningInsightsData }) {
  const topTrack = () => props.data.topTracks[0];
  const topArtist = () => props.data.topArtists[0];

  const repeatShare = () =>
    percentage(topTrack()?.listens ?? 0, props.data.totals.listens);

  const discoveryShare = () =>
    percentage(props.data.onePlayTracks, props.data.totals.tracks);

  return (
    <section class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <StatCard
        label="Long tail"
        value={`${discoveryShare()}%`}
        detail={`${props.data.onePlayTracks.toLocaleString()} tracks you heard exactly once in this range.`}
        delay={0}
      />
      <StatCard
        label="Heavy rotation"
        value={`${repeatShare()}%`}
        detail={
          topTrack()
            ? `${topTrack()?.name} is your most repeated track in this range.`
            : "No repeat champion yet."
        }
        delay={60}
      />
      <StatCard
        label="Top artist"
        value={topArtist()?.name ?? "—"}
        detail={
          topArtist()
            ? `${topArtist()?.listens.toLocaleString()} plays across ${topArtist()?.tracks.toLocaleString()} tracks.`
            : "Ranking starts after your first sync."
        }
        delay={120}
      />
      <StatCard
        label="Busiest day"
        value={
          props.data.busiestDay
            ? `${props.data.busiestDay.listens.toLocaleString()} plays`
            : "—"
        }
        detail={
          props.data.busiestDay
            ? `On ${formatDay(props.data.busiestDay.date)}, you could not stop.`
            : "No standout day yet."
        }
        delay={180}
      />
    </section>
  );
}

function InsightsContent(props: { data: ListeningInsightsData }) {
  return (
    <div class="space-y-10">
      <OverviewStatCards data={props.data} />
      <ListeningHoursSection data={props.data} />
      <TimeVsPlaysSection data={props.data} />
      <section class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <TrendSection data={props.data} />
        <OnRepeatSection data={props.data} />
      </section>
      <MostPlayedSection data={props.data} />
      <LongTailStatCards data={props.data} />
    </div>
  );
}

function PreviewBanner(props: { onExit?: () => void }) {
  return (
    <Alert tone="warn" title="Sample data" class="insight-rise" role="status">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <p class="max-w-2xl">
          This is a preview of the insights you get once listening stats are
          connected. None of these plays are from your account.
        </p>
        <Button class="btn-sm shrink-0" onClick={props.onExit}>
          Exit preview
        </Button>
      </div>
    </Alert>
  );
}

function InsightsHeader(props: {
  preview?: boolean;
  rangeLabel: string;
  generatedAt: number;
  onReload: () => void;
  range?: InsightsRange;
}) {
  const storyHref = () =>
    props.preview
      ? `/story?preview=1&range=${props.range ?? "month"}`
      : `/story?range=${props.range ?? "month"}`;

  return (
    <div class="flex flex-wrap items-end justify-between gap-4 border-b-4 border-[var(--ink)] pb-4">
      <div class="flex min-w-0 flex-wrap items-center gap-4">
        <div class="insight-vinyl h-12 w-12 shrink-0 rounded-full border-4 border-[var(--ink)] bg-[var(--ink)] max-[360px]:hidden">
          <div class="flex h-full w-full items-center justify-center">
            <div class="h-4 w-4 rounded-full border-[3px] border-[var(--ink)] bg-[var(--green)]" />
          </div>
        </div>
        <div class="text-column">
          <div class="eyebrow mb-2">
            {props.preview ? "A preview with sample data" : props.rangeLabel}
          </div>
          <h2
            id="insights-heading"
            class="text-display font-black uppercase leading-none tracking-tighter [overflow-wrap:anywhere]"
          >
            Listening insights
          </h2>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <a href={storyHref()} class={buttonClass("primary", "shadow-hard")}>
          ▶ Play your stats
        </a>
        <Show when={!props.preview}>
          <span class="meta">Updated {formatDate(props.generatedAt)}</span>
          <Button class="btn-sm" onClick={props.onReload}>
            Reload
          </Button>
        </Show>
        <Show when={props.preview}>
          <span class="border-[3px] border-[var(--ink)] bg-[var(--green)] px-3 py-2 text-[0.65rem] font-black uppercase tracking-widest">
            Preview
          </span>
        </Show>
      </div>
    </div>
  );
}

export function ListeningInsights(props: {
  data: ListeningInsightsData;
  onReload: () => void;
  rangeLabel: string;
  controls?: JSX.Element;
  preview?: boolean;
  onExitPreview?: () => void;
  range?: InsightsRange;
}) {
  return (
    <section
      id="insights"
      aria-labelledby="insights-heading"
      class="scroll-mt-28 space-y-6"
    >
      <Show when={props.preview}>
        <PreviewBanner onExit={props.onExitPreview} />
      </Show>

      <InsightsHeader
        preview={props.preview}
        rangeLabel={props.rangeLabel}
        generatedAt={props.data.generatedAt}
        range={props.range}
        onReload={props.onReload}
      />

      <Show when={props.controls}>
        <div>{props.controls}</div>
      </Show>

      <Show when={!props.preview && props.data.totals.listens === 0}>
        <Alert tone="info" class="border-dashed">
          No listens in this range. Try a wider range or another date.
        </Alert>
      </Show>

      <InsightsContent data={props.data} />
    </section>
  );
}
