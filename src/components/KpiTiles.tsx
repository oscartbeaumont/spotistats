import type { ListeningInsights } from "~/api";
import { formatDayShort } from "~/lib/insights";
import {
  averagePlayMinutes,
  formatHours,
  percentChange,
  streakSeries,
  streakStart,
} from "~/lib/overview";

import { AnimatedNumber } from "./AnimatedNumber";
import { Tile } from "~/ui/Tile";

/**
 * The four KPI tiles (DESIGN.md → Components). Each compares with the previous
 * equal period, and each sparkline is the trend series the chart below uses,
 * so a range change retargets the tile and the chart together.
 */
const delta = (current: number, before: number | undefined) => {
  const change = percentChange(current, before);

  if (change === null) return undefined;

  return {
    value: `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change).toFixed(1)}%`,
    direction: change > 0 ? ("up" as const) : change < 0 ? ("down" as const) : ("flat" as const),
    label: `${Math.abs(change).toFixed(1)} percent ${change < 0 ? "fewer" : "more"} than the previous period`,
  };
};

/** A tile always draws a strip; a one-point series still needs a shape. */
const sparkline = (values: readonly number[]) =>
  values.length > 0 ? values : [0, 0, 0];

export function KpiTiles(props: { insights: ListeningInsights }) {
  const totals = () => props.insights.totals;
  const previous = () => props.insights.previous;
  const trend = () => props.insights.trend;

  const busiest = () => {
    const day = props.insights.busiestDay;

    if (day === null) return undefined;

    return trend().findIndex((bucket) => bucket.bucket === day.date);
  };

  const activeDays = () => Math.max(1, totals().activeDays);
  const perDay = () => Math.round(totals().listens / activeDays());
  const perPlay = () => averagePlayMinutes(totals().listeningMs, totals().listens);

  /** Listening time to the minute, for the tile's hover card. */
  const exactTime = () => {
    const minutes = Math.round(totals().listeningMs / 60_000);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;

    if (hours === 0) return `${rest}m`;

    return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  };

  const playsTooltip = () =>
    `${totals().listens.toLocaleString()} plays across ${totals().activeDays.toLocaleString()} active ${
      totals().activeDays === 1 ? "day" : "days"
    }`;

  const timeTooltip = () =>
    perPlay() === null ? exactTime() : `${exactTime()} · ${perPlay()}m per track`;

  const artistsTooltip = () => {
    const top = props.insights.topArtists[0];

    if (top === undefined) {
      return `${totals().artists.toLocaleString()} artists · ${totals().tracks.toLocaleString()} tracks`;
    }

    return `${top.name} leads with ${top.listens.toLocaleString()} ${
      top.listens === 1 ? "play" : "plays"
    }`;
  };

  // The API has no per-day artist counts. The five top-artist totals are not
  // a time series, and drawing them as bars read as five chunky slabs, so the
  // Artists tile has no sparkline rather than a misleading one.
  const streakFrom = () => {
    const index = streakStart(trend(), props.insights.trendUnit);

    if (index === null) return null;

    const bucket = trend()[index]?.bucket;

    return bucket === undefined ? null : formatDayShort(bucket);
  };

  return (
    <div class="tile-grid">
      <Tile
        tone="cobalt"
        label="Listens"
        hoverable
        tooltip={{ label: "Listens", value: playsTooltip() }}
        value={
          <AnimatedNumber
            value={totals().listens}
            format={(value) => Math.round(value).toLocaleString()}
          />
        }
        valueTarget={totals().listens.toLocaleString()}
        sub={totals().listens === 0 ? undefined : `about ${perDay()} a day`}
        delta={delta(totals().listens, previous()?.listens)}
        bars={sparkline(trend().map((bucket) => bucket.listens))}
        highlight={busiest()}
      />
      <Tile
        tone="coral"
        label="Listening time"
        hoverable
        tooltip={{ label: "Listening time", value: timeTooltip() }}
        value={
          <AnimatedNumber
            value={totals().listeningMs / 3_600_000}
            format={(value) => `${formatHours(value * 3_600_000)}h`}
          />
        }
        valueTarget={`${formatHours(totals().listeningMs)}h`}
        sub={perPlay() === null ? undefined : `${perPlay()}m per track`}
        delta={delta(totals().listeningMs, previous()?.listeningMs)}
        bars={sparkline(trend().map((bucket) => bucket.listeningMs))}
      />
      <Tile
        tone="lilac"
        label="Artists"
        hoverable
        tooltip={{ label: "Artists", value: artistsTooltip() }}
        value={
          <AnimatedNumber
            value={totals().artists}
            format={(value) => Math.round(value).toLocaleString()}
          />
        }
        valueTarget={totals().artists.toLocaleString()}
        sub={totals().tracks === 0 ? undefined : `${totals().tracks.toLocaleString()} tracks`}
        delta={delta(totals().artists, previous()?.artists)}
      />
      <Tile
        tone="butter"
        label="Streak"
        hoverable
        tooltip={{
          label: "Streak",
          value: `${props.insights.streak.current.toLocaleString()} ${
            props.insights.streak.current === 1 ? "day" : "days"
          } in a row · best ${props.insights.streak.longest.toLocaleString()}`,
        }}
        value={
          <span class="inline-flex items-baseline gap-1.5">
            {/* The unit is a sibling of the reserved number, so the hidden
                target matches the number's own type size and the unit never
                moves as the count-up gains a digit. */}
            <span
              class="relative grid"
              data-value-target={props.insights.streak.current.toLocaleString()}
            >
              <span class="absolute inset-0">
                <AnimatedNumber value={props.insights.streak.current} />
              </span>
            </span>
            <span class="text-[0.62em]">
              {props.insights.streak.current === 1 ? "day" : "days"}
            </span>
          </span>
        }
        sub={
          streakFrom() === null
            ? "days in a row"
            : `since ${streakFrom()}`
        }
        delta={{
          value: `best ${props.insights.streak.longest.toLocaleString()} days`,
          direction: "flat",
          label: `Longest streak ${props.insights.streak.longest} days`,
        }}
        bars={streakSeries(trend(), props.insights.trendUnit)}
        highlight={trend().length - 1}
      />
    </div>
  );
}
