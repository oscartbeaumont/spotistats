import { AnimatedNumber } from "~/components/AnimatedNumber";
import { NowPlayingCard } from "~/components/NowPlayingCard";
import { Tile } from "~/ui/Tile";

/**
 * The hero mosaic: the real Tile and NowPlayingCard, filled with fixture
 * numbers. It is a picture of the product, so assistive technology skips it;
 * the copy beside it carries the same promise.
 */

const listensBars = [
  3, 5, 4, 7, 5, 8, 6, 9, 7, 8, 6, 10, 7, 9, 5, 8, 6, 9, 7, 10, 8, 6, 9, 12,
];

const streakBars = Array.from({ length: 24 }, (_, index) => (index % 8) + 1);

const listeningBars = Array.from({ length: 24 }, (_, index) =>
  index % 2 === 0 ? 2 : 6,
);

const artistBars = [
  2, 4, 6, 8, 10, 3, 5, 7, 9, 2, 4, 6, 8, 10, 3, 5, 7, 9, 2, 4, 6, 8, 10, 11,
];

const tileDelay = (index: number) => ({ "--i": index });

export function HeroMosaic() {
  return (
    // Two tiles per row until enlarged text no longer fits them; the
    // container query behind `.hero-mosaic` is written in rem, so it follows
    // the reader's text size rather than the viewport alone.
    <div aria-hidden="true" class="hero-mosaic min-w-0">
      <div class="grid grid-cols-2 gap-3 md:gap-4">
        <div class="enter min-w-0" style={tileDelay(0)}>
          <Tile
            tone="cobalt"
            label="Listens"
            value={<AnimatedNumber value={1734} />}
            valueTarget="1,734"
            sub="about 8 a day"
            delta={{ value: "+12.4%", direction: "up", label: "12.4 percent more than last month" }}
            bars={listensBars}
            class="h-full"
          />
        </div>
        <div class="enter min-w-0" style={tileDelay(1)}>
          <Tile
            tone="butter"
            label="Streak"
            value={<AnimatedNumber value={12} format={(value) => `${Math.round(value)} days`} />}
            valueTarget="12 days"
            sub="since 26 Nov"
            delta={{ value: "best 31", direction: "flat" }}
            bars={streakBars}
            class="h-full"
          />
        </div>

        <div class="enter col-span-2 min-w-0" style={tileDelay(2)}>
          <NowPlayingCard
            service="spotify"
            title="Neon Hours"
            artist="Low Season"
            meta="42 plays this month"
            progressMs={72_000}
            durationMs={228_000}
            class="h-full"
          />
        </div>

        <div class="enter min-w-0" style={tileDelay(3)}>
          <Tile
            tone="coral"
            label="Listening time"
            value={<AnimatedNumber value={83.9} format={(value) => `${value.toFixed(1)}h`} />}
            valueTarget="83.9h"
            sub="3m per track"
            delta={{ value: "+8.1%", direction: "up" }}
            bars={listeningBars}
            class="h-full"
          />
        </div>
        <div class="enter min-w-0" style={tileDelay(4)}>
          <Tile
            tone="lilac"
            label="Artists"
            value={<AnimatedNumber value={96} />}
            valueTarget="96"
            sub="412 tracks"
            delta={{ value: "−3.0%", direction: "down" }}
            bars={artistBars}
            class="h-full"
          />
        </div>
      </div>
    </div>
  );
}
