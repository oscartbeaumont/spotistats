import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  json,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: the listening story (T35).
 *
 * The stats endpoint is stubbed with the reference month, so the screenshots
 * show the eight card types without a seeded UserStore. The story auto-advances
 * after seven seconds, so the scenario pauses on arrival and drives it with
 * the arrows; the auto-advance itself is checked once, at the end.
 */

const day = 86_400_000;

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

const insights = {
  generatedAt: Date.now(),
  totals: {
    listens: 1734,
    tracks: 412,
    artists: 96,
    listeningMs: 83.9 * 3_600_000,
    activeDays: 28,
    newTracks: 37,
    firstPlayedAtMs: Date.now() - 400 * day,
    lastPlayedAtMs: Date.now(),
  },
  streak: { current: 12, longest: 31, longestEndedOn: "2026-03-31" },
  hours: Array.from({ length: 24 }, (_, hour) =>
    hour === 12 ? 210 : 8 + ((hour * 37) % 140),
  ),
  weekdays: [220, 240, 260, 280, 320, 360, 300],
  trend: dayKeys("2026-11-09", 30).map((bucket, index) => ({
    bucket,
    listens: 40 + ((index * 23) % 70),
    listeningMs: (40 + ((index * 23) % 70)) * 190_000,
  })),
  trendUnit: "day",
  topTracks: [
    ["Neon Hours", "Low Season", 42, "#FF6B4A"],
    ["Paper Satellites", "Paper Satellites", 36, "#2F4BFF"],
    ["Soft Static", "Mira Vale", 30, "#FFE27A"],
    ["Afterimage", "Soft Static", 24, "#CBB8FF"],
    ["Night Bus Home", "Northbound", 18, "#17784A"],
  ].map(([name, artist, listens, colour]) => ({
    trackId: name,
    name,
    artistNames: artist,
    imageUrl: cover(String(colour), String(name).slice(0, 4)),
    externalUrl: null,
    listens: Number(listens),
  })),
  topArtists: [
    ["Low Season", 61],
    ["Mira Vale", 53],
    ["Northbound", 45],
    ["Soft Static", 37],
    ["Paper Satellites", 29],
  ].map(([name, listens]) => ({ name, listens: Number(listens), tracks: 8 })),
  onePlayTracks: 7,
  lateNightListens: 312,
  busiestDay: { date: "2026-11-21", listens: 38 },
  previous: {
    fromMs: Date.now() - 60 * day,
    toMs: Date.now() - 30 * day,
    listens: 1500,
    tracks: 390,
    artists: 92,
    listeningMs: 78 * 3_600_000,
    activeDays: 24,
    streak: { current: 8, longest: 28 },
    trend: Array.from({ length: 30 }, () => 50),
  },
};

const slideLabel = async (page: any): Promise<string> =>
  (await page.locator('article[aria-roledescription="slide"]').getAttribute("aria-label")) ??
  "";

const pauseStory = async (page: any) => {
  await page.getByRole("button", { name: "Pause Rewind" }).click();
  await page.getByRole("button", { name: "Resume Rewind" }).waitFor();
  // The report should show the card, not the button's focus ring.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
};

const nextSlide = async (page: any) => {
  await page.getByRole("button", { name: "Next slide" }).click();
  // The screenshot should show the card, not the button's focus ring.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
};

export default {
  title: "QA: listening story",
  baseUrl: "http://127.0.0.1:5338",
  steps: [
    {
      name: "the story opens on the blue intro and pauses for review",
      run: async (page: any) => {
        await signIn(page);
        await page.route("**/api/stats/insights*", (route: any) => route.fulfill(json(insights)));
        await page.goto("/rewind?range=30d");
        await page.getByText("1,734").waitFor();
        await page.getByText("LAST 30 DAYS").waitFor();
        await pauseStory(page);

        assert.equal(await page.locator(".story-progress-track").count(), 8);
        assert.equal(await slideLabel(page), "1 of 8");
        assert.match(await page.locator("article").innerText(), /412 tracks · 96 artists · 83.9 hours/);
        assert.match(await page.locator("article").innerText(), /28 of 30/);
        await assertNoHorizontalOverflow(page, "story desktop");
      },
    },
    {
      name: "the time slide reads 83.9 hours",
      run: async (page: any) => {
        // The side arrows are the desktop control; a phone taps the card, and
        // that path is covered below.
        if ((page.viewportSize()?.width ?? 0) >= 768) await nextSlide(page);
        else await page.keyboard.press("ArrowRight");
        await page.getByText("83.9").waitFor();
        await page.getByText("Days of music").waitFor();
        await page.getByText("3.5 days").waitFor();
        await page.getByText("Average per day").waitFor();
        await page.getByText("2h 48m").waitFor();
        assert.match(
          await page.locator("article").innerText(),
          /Active days[\s\S]*28 of 30/,
        );
        assert.equal(await slideLabel(page), "2 of 8");
      },
    },
    {
      name: "the top artist slide ranks artists 2 to 5",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByRole("heading", { name: "Low Season" }).waitFor();
        await page.getByText(/61 plays · 4% of your plays/).waitFor();
        assert.match(await page.locator("article").innerText(), /Mira Vale/);
        assert.match(await page.locator("article").innerText(), /Paper Satellites/);
        assert.equal(await slideLabel(page), "3 of 8");
      },
    },
    {
      name: "the top track slide shows its cover and the runners-up",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByRole("heading", { name: "Neon Hours" }).waitFor();
        await page.getByText(/Low Season · 42 plays/).waitFor();
        assert.equal(await page.locator("article img").count(), 1);
        assert.equal(await slideLabel(page), "4 of 8");
      },
    },
    {
      name: "the hours slide draws 24 bars with the peak in coral",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        assert.equal(
          (await page.locator("article .story-value").first().innerText()).trim(),
          "12pm",
        );
        await page.getByText("was your busiest hour").waitFor();
        assert.equal(await page.locator("article .story-bar").count(), 24);

        const peak = await page.evaluate(() => {
          const bars = [...document.querySelectorAll("article .story-bar")];
          const coral = bars.find(
            (bar) => getComputedStyle(bar).backgroundColor === "rgb(255, 107, 74)",
          );

          return coral ? getComputedStyle(coral).opacity : null;
        });

        assert.equal(peak, "1");
        assert.match(await page.locator("article").innerText(), /18% of your plays were between 10pm and 5am/);
      },
    },
    {
      name: "the streak slide counts the current run",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByText("days in a row").waitFor();
        await page.getByText(/Longest: 31 days, in March/).waitFor();
        assert.equal(await page.locator("article .grid > span").count(), 35);
      },
    },
    {
      name: "the busiest day slide names the day and its plays",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByText(/38 plays in one day/).waitFor();
        await page.getByText("21 Nov").waitFor();
        await page.getByText(/7 songs you only played once/).waitFor();
      },
    },
    {
      name: "the summary ends on the share action",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByRole("heading", { name: "Your highlights" }).waitFor();
        await page.getByText("YOUR 30 DAYS").waitFor();
        await page.getByRole("button", { name: /Share your month/ }).waitFor();
        await page.getByText("Longest streak").waitFor();
        assert.equal(await slideLabel(page), "8 of 8");
      },
    },
    {
      name: "pause holds the slide and resume continues",
      run: async (page: any) => {
        await page.keyboard.press("ArrowLeft");
        await page.getByText(/38 plays in one day/).waitFor();

        // The story has been paused since the first step: resume it, then
        // pause again so the elapsed-time path is what the check exercises.
        // A probe on the card survives both transitions only if neither
        // remounts it, which would replay the slide's entrance.
        await page.evaluate(() => {
          document
            .querySelector('article[aria-roledescription="slide"]')
            ?.setAttribute("data-probe", "kept");
        });

        await page.getByRole("button", { name: "Resume Rewind" }).click();
        await pauseStory(page);
        await page.waitForTimeout(1_200);
        assert.equal(await slideLabel(page), "7 of 8");
        assert.equal(
          await page
            .locator('article[aria-roledescription="slide"]')
            .getAttribute("data-probe"),
          "kept",
        );
        await page.getByRole("button", { name: "Resume Rewind" }).click();
        await page.getByRole("button", { name: "Pause Rewind" }).waitFor();
      },
    },
    {
      name: "Escape closes the story",
      run: async (page: any) => {
        await page.keyboard.press("Escape");
        await page.waitForURL((url: URL) => url.pathname === "/overview");
        await page.getByRole("navigation", { name: "Main" }).waitFor();
        assert.equal(
          await page.locator('article[aria-roledescription="slide"]').count(),
          0,
        );
      },
    },
    {
      name: "a tap advances the story on a phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/rewind?range=30d");
        await page.getByText("1,734").waitFor();
        await pauseStory(page);
        await assertNoHorizontalOverflow(page, "story 390");

        await page.mouse.click(300, 420);
        await page.getByText("83.9").waitFor();
        assert.equal(await slideLabel(page), "2 of 8");
      },
    },
    {
      name: "a downward swipe closes the story",
      run: async (page: any) => {
        await page.mouse.move(195, 300);
        await page.mouse.down();
        await page.mouse.move(195, 520, { steps: 6 });
        await page.mouse.up();
        await page.waitForURL((url: URL) => url.pathname === "/overview");
        await page.getByRole("navigation", { name: "Main" }).waitFor();
      },
    },
    {
      name: "reduced motion keeps the story usable without transforms",
      run: async (page: any) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/rewind?range=30d");
        await page.getByText("1,734").waitFor();
        await pauseStory(page);

        const scale = await page.evaluate(
          () =>
            (document.querySelector(".story-progress-fill") as HTMLElement | null)?.style
              .transform ?? "",
        );

        assert.match(scale, /scaleX\(1\)/);
        await page.keyboard.press("ArrowRight");
        await page.getByText("83.9").waitFor();
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
    {
      name: "the story auto-advances, and 200% text does not overflow",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/rewind?range=30d");
        await page.getByText("1,734").waitFor();
        await page.waitForTimeout(7_600);
        assert.equal(await slideLabel(page), "2 of 8");

        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "story 390 200%");
        await setFontScale(page, 100);
      },
    },
    {
      name: "an empty range says there is nothing to tell",
      run: async (page: any) => {
        await page.unroute("**/api/stats/insights*");
        await page.route("**/api/stats/insights*", (route: any) =>
          route.fulfill(
            json({
              ...insights,
              totals: {
                ...insights.totals,
                listens: 0,
                tracks: 0,
                artists: 0,
                listeningMs: 0,
                activeDays: 0,
                newTracks: 0,
              },
              streak: { current: 0, longest: 0, longestEndedOn: null },
              hours: Array.from({ length: 24 }, () => 0),
              topTracks: [],
              topArtists: [],
              onePlayTracks: 0,
              lateNightListens: 0,
              busiestDay: null,
            }),
          ),
        );

        await page.goto("/rewind?range=30d");
        await page.getByRole("heading", { name: "Nothing to rewind yet" }).waitFor();
        await page.getByRole("button", { name: "Back to Spotistats" }).waitFor();
        assert.equal(
          await page
            .getByRole("link", { name: "Open Connections" })
            .getAttribute("href"),
          "/settings/connections",
        );
        assert.equal(
          await page.locator('article[aria-roledescription="slide"]').count(),
          0,
        );
        assert.equal(await page.locator(".story-progress-track").count(), 0);

        // Restore the month's numbers for the range fallback that follows.
        await page.unroute("**/api/stats/insights*");
        await page.route("**/api/stats/insights*", (route: any) =>
          route.fulfill(json(insights)),
        );
      },
    },
    {
      name: "a custom range keeps its dates, and a bare one falls back to a month",
      run: async (page: any) => {
        await page.goto("/rewind?range=custom&from=2026-11-09&to=2026-12-08");
        await page.getByText("CUSTOM RANGE").waitFor();
        await pauseStory(page);
        await page.goto("/rewind?range=custom");
        await page.getByText("LAST 30 DAYS").waitFor();
        await pauseStory(page);
      },
    },
  ],
};
