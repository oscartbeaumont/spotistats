import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  demoDisplayName,
  json,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: the overview page (T29) with a month of fictional listening.
 *
 * The stats and now-playing endpoints are intercepted so the screenshot shows
 * the reference numbers without a real service or a seeded UserStore. The
 * fixtures are shaped exactly like `/api/stats/insights` and
 * `/api/now-playing`, so the page code under test is the real one.
 */

const day = 86_400_000;

/** A painted square cover, so the table has artwork without network access. */
const cover = (background: string, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" rx="10" fill="${background}"/><text x="12" y="104" font-family="monospace" font-size="16" fill="#121212">${label}</text></svg>`,
  )}`;

const dayKeys = (start: string, count: number) => {
  const from = Date.parse(`${start}T00:00:00Z`);

  return Array.from({ length: count }, (_, index) =>
    new Date(from + index * day).toISOString().slice(0, 10),
  );
};

const monthListens = [
  41, 68, 54, 82, 74, 49, 38, 57, 88, 102, 91, 64, 52, 46, 39, 35, 48, 74,
  106, 96, 78, 70, 55, 66, 84, 79, 61, 58, 63, 72,
];

const previousMonth = [
  38, 60, 51, 74, 66, 44, 34, 52, 79, 94, 85, 58, 47, 41, 36, 32, 44, 68,
  98, 88, 72, 64, 50, 60, 76, 71, 56, 52, 57, 65,
];

const tracks = [
  ["Neon Hours", "Low Season", "42", "#FF6B4A"],
  ["Paper Satellites", "Paper Satellites", "36", "#2F4BFF"],
  ["Soft Static", "Mira Vale", "30", "#FFE27A"],
  ["Afterimage", "Soft Static", "24", "#CBB8FF"],
  ["Night Bus Home", "Northbound", "18", "#17784A"],
];

const artists = [
  ["Low Season", 61],
  ["Mira Vale", 53],
  ["Northbound", 45],
  ["Soft Static", 37],
  ["Paper Satellites", 29],
];

const makeInsights = (options: {
  readonly unit: "day" | "month";
  readonly buckets: ReadonlyArray<string>;
  readonly listens: ReadonlyArray<number>;
  readonly previous: ReadonlyArray<number>;
  readonly listensTotal: number;
  readonly listeningMs: number;
  readonly artistsTotal: number;
  readonly tracksTotal: number;
  readonly peakHour: number;
}) => ({
  generatedAt: Date.now(),
  totals: {
    listens: options.listensTotal,
    tracks: options.tracksTotal,
    artists: options.artistsTotal,
    listeningMs: options.listeningMs,
    activeDays: 30,
    newTracks: 37,
    firstPlayedAtMs: Date.now() - 400 * day,
    lastPlayedAtMs: Date.now(),
  },
  streak: {
    current: 12,
    longest: 31,
    longestEndedOn: "2026-11-16",
  },
  hours: Array.from({ length: 24 }, (_, hour) =>
    hour === options.peakHour ? 210 : 8 + ((hour * 37) % 140),
  ),
  weekdays: [220, 240, 260, 280, 320, 360, 300],
  trend: options.buckets.map((bucket, index) => ({
    bucket,
    listens: options.listens[index] ?? 0,
    listeningMs: (options.listens[index] ?? 0) * 190_000,
  })),
  trendUnit: options.unit,
  topTracks: tracks.map(([name, artist, listens, colour]) => ({
    trackId: name,
    name,
    artistNames: artist,
    imageUrl: cover(colour ?? "#FF6B4A", (name ?? "").slice(0, 4)),
    externalUrl: null,
    listens: Number(listens),
  })),
  topArtists: artists.map(([name, listens]) => ({
    name,
    listens,
    tracks: Math.round(Number(listens) / 2),
  })),
  onePlayTracks: 186,
  lateNightListens: Math.round(options.listensTotal * 0.18),
  busiestDay: { date: options.buckets[12] ?? "", listens: 106 },
  previous: {
    fromMs: Date.now() - 60 * day,
    toMs: Date.now() - 30 * day,
    listens: Math.round(options.listensTotal / 1.124),
    tracks: options.tracksTotal,
    artists: Math.round(options.artistsTotal / 0.97),
    listeningMs: Math.round(options.listeningMs / 1.081),
    activeDays: 21,
    streak: { current: 8, longest: 28 },
    trend: options.previous,
  },
});

const monthInsights = makeInsights({
  unit: "day",
  buckets: dayKeys("2026-11-09", 30),
  listens: monthListens,
  previous: previousMonth,
  listensTotal: 1734,
  listeningMs: 83.9 * 3_600_000,
  artistsTotal: 96,
  tracksTotal: 412,
  peakHour: 12,
});

const sixMonthInsights = makeInsights({
  unit: "month",
  buckets: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
  listens: [820, 940, 1010, 1180, 1290, 1450],
  previous: [760, 880, 960, 1100, 1210, 1300],
  listensTotal: 6690,
  listeningMs: 322.4 * 3_600_000,
  artistsTotal: 214,
  tracksTotal: 1480,
  peakHour: 20,
});

const weekInsights = (weekStart: string) => ({
  weekStart,
  weekEnd: new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * day)
    .toISOString()
    .slice(0, 10),
  isPartial: false,
  insights: makeInsights({
    unit: "day",
    buckets: dayKeys(weekStart, 7),
    listens: [52, 68, 61, 74, 88, 102, 64],
    previous: [44, 58, 55, 62, 70, 84, 58],
    listensTotal: 509,
    listeningMs: 24.6 * 3_600_000,
    artistsTotal: 48,
    tracksTotal: 214,
    peakHour: 21,
  }),
});

const nowPlaying = {
  service: "spotify",
  title: "Neon Hours",
  artists: ["Low Season"],
  imageUrl: cover("#FF6B4A", "NEON"),
  progressMs: 72_000,
  durationMs: 228_000,
  isPlaying: true,
};

/** Serves the fictional overview API; `variant` picks which answer a range gets. */
async function installOverviewRoutes(
  page: any,
  options: { variant?: "sample" | "empty" | "error"; delayMs?: number } = {},
) {
  const variant = options.variant ?? "sample";

  await page.route("**/api/stats/**", async (route: any) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (options.delayMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }

    if (variant === "error") {
      await route.fulfill(json({ error: "Upstream" }, 502));

      return;
    }

    if (path === "/api/stats/insights") {
      if (variant === "empty") {
        await route.fulfill(
          json({
            ...monthInsights,
            totals: {
              ...monthInsights.totals,
              listens: 0,
              tracks: 0,
              artists: 0,
              listeningMs: 0,
              activeDays: 0,
              newTracks: 0,
              firstPlayedAtMs: null,
              lastPlayedAtMs: null,
            },
            hours: Array.from({ length: 24 }, () => 0),
            weekdays: Array.from({ length: 7 }, () => 0),
            trend: monthInsights.trend.map((bucket) => ({ ...bucket, listens: 0, listeningMs: 0 })),
            topTracks: [],
            topArtists: [],
            busiestDay: null,
            lateNightListens: 0,
            streak: { current: 0, longest: 0, longestEndedOn: null },
            previous: { ...monthInsights.previous, listens: 0, listeningMs: 0 },
          }),
        );

        return;
      }

      const range = url.searchParams.get("range") ?? "30d";
      await route.fulfill(
        json(range === "6m" ? sixMonthInsights : monthInsights),
      );

      return;
    }

    if (path === "/api/stats/weeks") {
      await route.fulfill(
        json({
          weeks: [
            { weekStart: "2026-12-07", listens: 509, tracks: 214, listeningMs: 24.6 * 3_600_000, activeDays: 6 },
            { weekStart: "2026-11-30", listens: 612, tracks: 240, listeningMs: 29.1 * 3_600_000, activeDays: 7 },
          ],
          hasMore: false,
        }),
      );

      return;
    }

    const week = /^\/api\/stats\/weeks\/(\d{4}-\d{2}-\d{2})$/.exec(path);

    if (week?.[1] !== undefined) {
      await route.fulfill(json(weekInsights(week[1])));

      return;
    }

    await route.continue();
  });

  await page.route("**/api/now-playing", (route: any) =>
    route.fulfill(json(nowPlaying)),
  );
}

const headline = (page: any) => page.locator("main h1");

export default {
  title: "QA: overview page",
  baseUrl: "http://127.0.0.1:5330",
  steps: [
    {
      name: "signs in and loads a month of fictional listening",
      run: async (page: any) => {
        await signIn(page);
        await installOverviewRoutes(page);
        await page.goto("/overview");

        await headline(page).waitFor();
        assert.match(await headline(page).innerText(), /83\.9 hours of music this month/);

        // Four KPI tiles with the reference numbers.
        for (const label of ["Listens", "Listening time", "Artists", "Streak"]) {
          await page.getByRole("heading", { name: label, exact: true }).waitFor();
        }

        // The tiles count up from zero; wait for the animated layer to land.
        // The invisible width reserve also carries the final text, so reading
        // the tile's textContent would pass before the tween had started.
        await page.waitForFunction(
          () =>
            document
              .querySelector("[data-tile-value]")
              ?.textContent?.includes("1,734") === true,
        );
        const tileText = await page.locator("main").innerText();
        assert.match(tileText, /83\.9h/);
      },
    },
    {
      name: "draws the live card, daily chart, hour chart and top lists",
      run: async (page: any) => {
        // The full card is the wide-screen player; a phone shows the same
        // track in the fixed mini strip below xl.
        if ((page.viewportSize()?.width ?? 1440) >= 1280) {
          await page.getByRole("region", { name: "Now playing" }).waitFor();
          assert.match(
            await page.getByRole("region", { name: "Now playing" }).innerText(),
            /Neon Hours[\s\S]*Low Season/,
          );
        } else {
          const mini = page.locator("[data-mini-player]");
          await mini.waitFor();
          assert.match(await mini.innerText(), /Neon Hours[\s\S]*Low Season/);
        }

        // 30 current bars and 30 faded previous bars beside them.
        const daily = page.getByRole("img", { name: /Listens per day/ });
        assert.equal(await daily.locator(".bar").count(), 60);

        await page.getByRole("img", { name: /Listens by hour of day/ }).waitFor();

        // The legend's lilac is actually on the 10pm bar, and the small hours
        // are the pale tone rather than another ink column.
        const tones = await page.evaluate(() => {
          const chart = document.querySelector(
            '[role="img"][aria-label^="Listens by hour of day"]',
          );
          const bars = chart ? [...chart.querySelectorAll("span")] : [];

          return {
            late: bars[22] ? getComputedStyle(bars[22]).backgroundColor : null,
            early: bars[2] ? getComputedStyle(bars[2]).backgroundColor : null,
          };
        });

        assert.equal(tones.late, "rgb(203, 184, 255)");
        assert.equal(tones.early, "rgb(236, 231, 221)");

        const body = await page.locator("main").innerText();
        assert.match(body, /Top tracks/);
        assert.match(body, /All 412 tracks/);
        assert.match(body, /Top artists/);
        assert.match(body, /Busiest day · 21 Nov/);
        // The last screenshot of this state shows the two ranked lists.
        // The document is the app's scroll container, so scrolling it brings
        // the ranked lists into view.
        await page.evaluate(() =>
          document.scrollingElement?.scrollTo(0, document.scrollingElement.scrollHeight),
        );
      },
    },
    {
      name: "chart hover shows exact values",
      run: async (page: any) => {
        const daily = page.locator(".chart-plot").first();
        await daily.locator(".chart-hit").nth(10).hover();
        const tip = page.locator(".chart-tip");
        await tip.waitFor();
        assert.match(await tip.innerText(), /listens/);
        const hour = page.locator(".chart-plot").nth(1);
        await hour.locator(".chart-hit").nth(12).hover();
        await page.waitForTimeout(250);
        assert.match(await page.locator(".chart-tip").innerText(), /12pm/);
      },
    },
    {
      name: "the phone has one player, the fixed mini strip",
      run: async (page: any) => {
        if ((page.viewportSize()?.width ?? 1440) >= 1280) return;

        await headline(page).waitFor();
        await page.waitForTimeout(400);
        assert.equal(await page.locator("[data-mini-player]").count(), 1);
        assert.equal(
          await page.getByRole("region", { name: "Now playing" }).isVisible(),
          false,
          "the full card is not in the phone's flow",
        );
      },
    },
    {
      name: "desktop layout matches the reference grid",
      run: async (page: any) => {
        // The desktop grid is the point of this step, so the 390 run leaves it
        // to the 1440 run and screenshots the phone layout instead.
        if ((page.viewportSize()?.width ?? 0) < 1000) return;

        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.reload();
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(1_200);

        const layout = await page.evaluate(() => {
          const all = [...document.querySelectorAll("main section")];
          const tiles = all.filter((section) =>
            ["Listens", "Listening time", "Artists", "Streak"].includes(
              section.querySelector("h2")?.textContent ?? "",
            ),
          );
          const nowPlaying = document.querySelector(
            'section[aria-label="Now playing"]',
          );
          const daily = all.find(
            (section) => section.querySelector("h2")?.textContent === "Daily listens",
          );
          const main = document.querySelector("main");
          const lastTile =
            tiles.find(
              (section) => section.querySelector("h2")?.textContent === "Streak",
            ) ?? tiles.at(-1);

          return {
            padding: main ? getComputedStyle(main).paddingLeft : null,
            tileLeft: tiles[0]?.getBoundingClientRect().left ?? null,
            tileRight: lastTile?.getBoundingClientRect().right ?? null,
            nowPlayingRight:
              nowPlaying?.getBoundingClientRect().right ?? null,
            nowPlayingLeft:
              nowPlaying?.getBoundingClientRect().left ?? null,
            dailyRight: daily?.getBoundingClientRect().right ?? null,
          };
        });

        assert.match(
          await page.locator("main").innerText(),
          /about 58 a day/,
          "the desktop tile keeps its sub text",
        );
        assert.equal(layout.padding, "32px", "the page uses the desktop margin");
        assert.equal(layout.tileLeft, 32, "tiles start at the page margin");
        assert.ok(
          Math.abs((layout.nowPlayingRight ?? 0) - (layout.tileRight ?? 0)) <= 1,
          `now playing ends with the tile row (${layout.nowPlayingRight} vs ${layout.tileRight})`,
        );
        assert.ok(
          (layout.dailyRight ?? 0) <= (layout.nowPlayingLeft ?? Infinity),
          "the daily chart spans three of four columns",
        );
        await assertNoHorizontalOverflow(page, "overview 1440");
        await page.setViewportSize({ width: 1440, height: 900 });
      },
    },
    {
      name: "a range change retargets the chart and the headline",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
        );

        // Six monthly buckets, current and previous.
        const daily = page.getByRole("img", { name: /Listens per month/ });
        await daily.waitFor();
        assert.equal(await daily.locator(".bar").count(), 12);
      },
    },
    {
      name: "week mode shows the navigator and moves between weeks",
      run: async (page: any) => {
        const weekRequests: string[] = [];

        page.on("request", (request: any) => {
          const url = new URL(request.url());

          if (/^\/api\/stats\/weeks\/\d{4}-\d{2}-\d{2}$/.test(url.pathname)) {
            weekRequests.push(url.pathname);
          }
        });

        await page.getByRole("radio", { name: "Week" }).click();
        await page.getByRole("button", { name: "Previous week" }).waitFor();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("this week") ===
            true,
        );
        assert.match(await headline(page).innerText(), /hours of music this week/);
        await page.waitForTimeout(300);
        assert.equal(
          weekRequests.length,
          1,
          "choosing Week reads one week, not the same week twice",
        );

        const newer = page.getByRole("button", { name: "Next week" });
        assert.equal(await newer.isDisabled(), true);

        await page.getByRole("button", { name: "Previous week" }).click();
        await page.waitForTimeout(300);
        assert.equal(await page.getByRole("button", { name: "Next week" }).isDisabled(), false);
        assert.equal(weekRequests.length, 2, "moving a week reads one more week");
      },
    },
    {
      name: "custom folds the presets into a date chip and applies on the second day",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "Custom" }).click();
        await page.getByRole("dialog").waitFor();
        await page.getByRole("button", { name: "Show preset ranges" }).waitFor();

        // A phone shows one month, and the calendar opens on the end month,
        // so page back to reach November.
        if ((page.viewportSize()?.width ?? 1440) < 768) {
          await page.getByRole("button", { name: "Previous month" }).click();
          await page.waitForTimeout(150);
        }

        // There is no Apply: the second day commits the range.
        await page.getByLabel(/November 1, 2026/).click();
        await page.getByLabel(/November 30, 2026/).click();

        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("in this range") ===
            true,
        );
        assert.match(page.url(), /range=custom/);
        assert.match(page.url(), /from=2026-11-01/);
        assert.match(page.url(), /to=2026-11-30/);
      },
    },
    {
      name: "a failed range change keeps the numbers and offers a retry",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
        );

        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { variant: "error" });
        await page.getByRole("radio", { name: "Year" }).click();

        const notice = page.getByText(/Couldn't refresh/);
        await notice.waitFor({ timeout: 20_000 });
        // The last good numbers stay on screen rather than a blank error page.
        assert.match(await headline(page).innerText(), /over six months/);
        await page.getByRole("button", { name: "Retry" }).waitFor();
      },
    },
    {
      name: "the empty state keeps the layout and shows the welcome rail",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { variant: "empty" });
        await page.goto("/overview");
        await page.waitForFunction(
          () => document.querySelector("main h1")?.textContent?.includes("Turn on history") === true,
        );

        assert.match(await page.locator("main").innerText(), /Turn on history/);
        assert.match(await page.locator("main").innerText(), /No plays to chart yet/);
        // Tiles read as dashes, never as zeros pretending to be data.
        assert.match(await page.locator("main").innerText(), /—/);
        assert.doesNotMatch(await page.locator("main").innerText(), /Top tracks/);
      },
    },
    {
      name: "an empty account with history on points at the first plays",
      run: async (page: any) => {
        // A connected account with nothing recorded: the other empty copy.
        await signIn(page, { linkedService: "spotify" });
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { variant: "empty" });
        await page.goto("/overview");
        await page.waitForFunction(
          () =>
            document
              .querySelector("main h1")
              ?.textContent?.includes("Your listening history starts here") === true,
        );
        await page.getByText("Waiting for your first plays").waitFor();
        assert.doesNotMatch(
          await page.locator("main").innerText(),
          /Nothing in this range/,
        );
      },
    },
    {
      name: "a failed load offers a retry instead of a blank page",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { variant: "error" });
        await page.goto("/overview");
        const failure = page.locator('main section[role="alert"]');
        await failure.waitFor({ timeout: 15_000 });
        assert.match(await failure.innerText(), /couldn't load|didn't answer/i);
        await page.getByRole("button", { name: "Try again" }).waitFor();

        // A failed load is not an empty account: no headline and no empty
        // copy may suggest the user has no history.
        assert.equal(await page.locator("main h1").count(), 0);
        assert.doesNotMatch(
          await page.locator("main").innerText(),
          /Your listening history starts here|Turn on history|History is on/,
        );
      },
    },
    {
      name: "the initial load shows tile and chart skeletons",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { delayMs: 4_000 });
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await page.locator(".skeleton").first().waitFor({ timeout: 5_000 });
        assert.ok((await page.locator(".skeleton").count()) >= 4);
      },
    },
    {
      name: "the first load does not shift the grid",
      note: "A 1.2s stats response must not move the card, the tiles or the charts.",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { delayMs: 1_200 });
        await page.addInitScript(() => {
          const shifts: number[] = [];

          (window as unknown as { __layoutShifts: number[] }).__layoutShifts = shifts;

          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              const shift = entry as PerformanceEntry & {
                hadRecentInput: boolean;
                value: number;
              };

              if (!shift.hadRecentInput) shifts.push(shift.value);
            }
          }).observe({ type: "layout-shift", buffered: true });
        });

        await page.goto("/", { waitUntil: "domcontentloaded" });
        await headline(page).waitFor();
        await page.waitForTimeout(2_500);

        const cls = await page.evaluate(() =>
          (
            (window as unknown as { __layoutShifts?: number[] }).__layoutShifts ?? []
          ).reduce((total, value) => total + value, 0),
        );

        assert.ok(cls < 0.02, `overview CLS is ${cls.toFixed(4)}`);

        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
      },
    },
    {
      name: "the phone layout stacks the page and keeps the range control sticky",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/overview");
        await headline(page).waitFor();
        await page.waitForTimeout(1_200);

        const sticky = await page.evaluate(() => {
          const control = document.querySelector(
            'main [data-slot="segmented-control"]',
          )?.parentElement?.parentElement;

          return control ? getComputedStyle(control).position : null;
        });
        assert.equal(sticky, "sticky");

        // Scrolling the document (the app's scroll container) pins it under
        // the 56px phone header.
        await page.evaluate(() => document.scrollingElement?.scrollTo(0, 420));
        await page.waitForTimeout(150);
        const pinned = await page.evaluate(() => {
          const control = document.querySelector(
            'main [data-slot="segmented-control"]',
          )?.parentElement?.parentElement;

          return control
            ? Math.round(control.getBoundingClientRect().top)
            : null;
        });
        assert.ok(
          pinned !== null && pinned >= 55 && pinned <= 58,
          `the range control is pinned under the header (${pinned})`,
        );
        await page.evaluate(() => document.scrollingElement?.scrollTo(0, 0));

        const tiles = await page.evaluate(() => {
          const sections = [...document.querySelectorAll("main section")].filter(
            (section) =>
              ["Listens", "Listening time", "Artists", "Streak"].includes(
                section.querySelector("h2")?.textContent ?? "",
              ),
          );

          return sections.slice(0, 4).map((section) => {
            const box = section.getBoundingClientRect();

            return { top: Math.round(box.top), left: Math.round(box.left) };
          });
        });

        assert.equal(tiles.length, 4);
        assert.equal(tiles[0]?.top, tiles[1]?.top, "the first two tiles share a row");
        assert.ok((tiles[2]?.top ?? 0) > (tiles[0]?.top ?? 0), "the second row follows");

        await assertNoHorizontalOverflow(page, "overview 390");

        const original = page.viewportSize();

        if (original !== null) await page.setViewportSize(original);
      },
    },
    {
      name: "a track arriving or ending leaves the page exactly where it was",
      run: async (page: any) => {
        const layout = () =>
          page.evaluate(() => {
            const rect = (element: Element | null | undefined) => {
              const box = element?.getBoundingClientRect();

              return box === undefined
                ? null
                : {
                    top: Math.round(box.top),
                    left: Math.round(box.left),
                    width: Math.round(box.width),
                    height: Math.round(box.height),
                  };
            };
            const daily = [...document.querySelectorAll("main section")].find(
              (section) => section.querySelector("h2")?.textContent === "Daily listens",
            );

            return {
              headline: rect(document.querySelector("main h1")),
              tiles: rect(document.querySelector("main .tile-grid")),
              daily: rect(daily),
            };
          });

        await page.unroute("**/api/now-playing");
        await page.route("**/api/now-playing", (route: any) => route.fulfill(json(null)));
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/overview");
        await headline(page).waitFor();
        await page.waitForTimeout(400);

        assert.equal(
          await page.getByRole("region", { name: "Now playing" }).count(),
          0,
          "nothing is drawn when nothing is playing",
        );
        const quiet = await layout();

        // The fourth column stays reserved, so a track that starts playing
        // cannot reflow the headline, the tiles or the chart below.
        await page.unroute("**/api/now-playing");
        await page.route("**/api/now-playing", (route: any) =>
          route.fulfill(json(nowPlaying)),
        );
        await page.reload();
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(400);

        assert.deepEqual(await layout(), quiet);

        // Restore the run's own viewport.
        await page.unroute("**/api/now-playing");
        await installOverviewRoutes(page);
        const original = page.viewportSize();

        if (original !== null) await page.setViewportSize(original);
      },
    },
    {
      name: "the page holds at 200% text on a phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/overview");
        await headline(page).waitFor();
        await setFontScale(page, 200);
        await page.waitForTimeout(200);

        await assertNoHorizontalOverflow(page, "overview 390 at 200% text");
        // The tiles still leave the value readable rather than clipped.
        const tile = await page.evaluate(() => {
          const value = [...document.querySelectorAll("main section")]
            .find((section) => section.querySelector("h2")?.textContent === "Listens")
            ?.querySelector(".text-tile-value");

          return value ? value.getBoundingClientRect().width : null;
        });
        assert.ok(tile !== null && tile > 0);
      },
    },
    {
      name: "reduced motion still shows the final numbers",
      run: async (page: any) => {
        await setFontScale(page, 100);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/overview");
        await headline(page).waitFor();

        // The count-up is skipped, so the tile is already at its final value.
        assert.match(await page.locator("main").innerText(), /1,734/);

        const animated = await page.evaluate(() => {
          const bar = document.querySelector("main .bar");

          return bar ? getComputedStyle(bar).animationName : null;
        });

        assert.ok(
          animated === "none" || animated === "insight-grow" || animated === "bar-grow",
          `unexpected animation ${animated}`,
        );
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
    {
      name: "a range change shows an updating pill while the numbers stay",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
        await page.goto("/overview");
        await headline(page).waitFor();

        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page, { delayMs: 900 });
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.getByText("Updating…").waitFor();
        // The old numbers are still the page's numbers while the new range
        // loads.
        assert.match(await headline(page).innerText(), /83\.9 hours of music this month/);

        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
        );
        await page.getByText("Updating…").waitFor({ state: "detached" });
      },
    },
    {
      name: "the overview reads the profile once for both share buttons",
      run: async (page: any) => {
        let profileRequests = 0;

        await page.route(/\/api\/profile$/, async (route: any) => {
          profileRequests += 1;
          await route.continue();
        });
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
        await page.goto("/overview");
        await headline(page).waitFor();
        await page.waitForTimeout(500);

        assert.equal(
          profileRequests,
          1,
          "the avatar menu and both share buttons share one profile read",
        );
        await page.unroute(/\/api\/profile$/);
      },
    },
    {
      name: "leaving the overview clears the shell's last track",
      note: "Nothing polls now-playing on the next page, so a frozen mini player must not stay behind.",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/overview");
        await headline(page).waitFor();

        // Below xl the fixed mini strip is the phone's player; the full card
        // is not in the flow there.
        await page.waitForTimeout(400);
        assert.equal(await page.locator("[data-mini-player]").count(), 1);

        await page
          .locator("nav.app-tabbar")
          .getByRole("link", { name: "Top" })
          .click();
        await page.waitForURL((url: URL) => url.pathname === "/top/tracks");
        await page.waitForTimeout(400);

        assert.equal(
          await page.locator("[data-mini-player]").count(),
          0,
          "the next page does not keep a frozen track",
        );
      },
    },
    {
      name: "a 401 mid-session explains itself on the sign-in screen",
      note: "The overview must not silently become the signed-out landing page.",
      run: async (page: any) => {
        await page.unroute("**/api/stats/**");
        await installOverviewRoutes(page);
        await page.goto("/overview");
        await headline(page).waitFor();

        await page.unroute("**/api/stats/**");
        await page.route("**/api/stats/insights**", (route: any) =>
          route.fulfill(json({ _tag: "Unauthorized" }, 401)),
        );
        await page.getByRole("radio", { name: "6 months" }).click();

        await page.waitForURL((url: URL) => url.pathname === "/signin");
        const url = new URL(page.url());

        assert.equal(url.searchParams.get("error"), "relogin");
        assert.equal(url.searchParams.get("return"), "/");
        await page
          .getByText(/Your connection expired|Your .* connection expired/)
          .waitFor();
      },
    },
  ],
};
