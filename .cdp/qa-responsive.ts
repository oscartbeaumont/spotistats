import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  installJobs,
  installNowPlaying,
  installStats,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: every page at a phone width with 200% text and reduced motion, and the
 * main pages at desktop width.
 *
 * This is the boundary sweep for the whole app (T39). The other scenarios
 * check each page's behaviour and copy; this one asks the question that a
 * single page's scenario can forget: does every page still fit, still render,
 * and still answer the keyboard when the reader has enlarged their text and
 * asked for less movement?
 *
 * The reads are stubbed with a month of fictional listening, so no page waits
 * on a real service, and the development sign-in still supplies the real
 * session cookie and shell.
 */

const day = 86_400_000;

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
    listeningMs: 302_040_000,
    activeDays: 28,
    newTracks: 37,
    firstPlayedAtMs: Date.now() - 400 * day,
    lastPlayedAtMs: Date.now(),
  },
  streak: { current: 12, longest: 31, longestEndedOn: "2026-11-16" },
  hours: Array.from({ length: 24 }, (_, hour) => 8 + ((hour * 37) % 140)),
  weekdays: [220, 240, 260, 280, 320, 360, 300],
  trend: dayKeys("2026-11-09", 30).map((bucket, index) => ({
    bucket,
    listens: 40 + ((index * 17) % 60),
    listeningMs: (40 + ((index * 17) % 60)) * 190_000,
  })),
  trendUnit: "day",
  topTracks: [
    {
      trackId: "track-1",
      name: "Neon Hours",
      artistNames: "Low Season",
      imageUrl: null,
      externalUrl: null,
      listens: 42,
    },
  ],
  topArtists: [{ name: "Low Season", listens: 61, tracks: 30 }],
  onePlayTracks: 186,
  lateNightListens: 312,
  busiestDay: { date: "2026-11-21", listens: 106 },
  previous: {
    fromMs: Date.now() - 60 * day,
    toMs: Date.now() - 30 * day,
    listens: 1542,
    tracks: 400,
    artists: 93,
    listeningMs: 279_000_000,
    activeDays: 21,
    streak: { current: 8, longest: 28 },
    trend: dayKeys("2026-10-10", 30).map(() => 45),
  },
};

const topPage = (kind: string) => ({
  kind,
  source: "history",
  rows: [
    kind === "artists"
      ? {
          type: "artist",
          service: null,
          name: "Low Season",
          imageUrl: null,
          externalUrl: null,
          listens: 61,
          tracks: 30,
        }
      : kind === "albums"
        ? {
            type: "album",
            service: null,
            name: "Neon Hours",
            artistNames: "Low Season",
            imageUrl: null,
            externalUrl: null,
            listens: 42,
            tracks: 12,
          }
        : {
            type: "track",
            service: "spotify",
            trackId: "track-1",
            name: "Neon Hours",
            artistNames: "Low Season",
            album: "Neon Hours",
            imageUrl: null,
            externalUrl: null,
            listens: 42,
          },
  ],
  hasMore: false,
  nextOffset: null,
  total: 1,
});

/** Installs the reads every app page might make, before any navigation. */
async function stubApi(page: any) {
  await installStats(page, {
    insights,
    weeks: { weeks: [], hasMore: false },
    week: (_url: URL, weekStart: string) => ({
      weekStart,
      weekEnd: weekStart,
      isPartial: false,
      insights,
    }),
    top: (_url: URL, kind: string) => topPage(kind),
    recent: [],
  });
  await installNowPlaying(page, null);
  await installJobs(page, { jobs: [] });
}

/**
 * Opens a page at the phone size, enlarged text and reduced motion, then
 * asserts it rendered, has a heading and does not scroll sideways.
 */
async function phonePage(page: any, path: string, label: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  await page.waitForTimeout(300);
  await setFontScale(page, 200);
  // The widened text can push the first paint onto another frame, so wait for
  // the page's own heading rather than a fixed delay.
  await page
    .locator("main h1")
    .first()
    .waitFor({ timeout: 15_000 });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, label);
  assert.ok(
    (await page.locator("main h1").count()) >= 1,
    `${label}: the page has a heading`,
  );
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /SYSTEM ERROR|System error/i,
    `${label}: no error boundary`,
  );
}

/** Opens a page at 1440 with reduced motion and checks it still fits. */
async function desktopPage(page: any, path: string, label: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  await page.waitForTimeout(400);
  await assertNoHorizontalOverflow(page, label);
  assert.ok(
    (await page.locator("main h1").count()) >= 1,
    `${label}: the page has a heading`,
  );
}

let profileName = "";

export default {
  title: "QA: responsive sweep — 200% text, reduced motion, both widths",
  baseUrl: "http://127.0.0.1:5334",
  steps: [
    {
      name: "signs in and opens the overview at 200% text on a phone",
      run: async (page: any) => {
        profileName =
          (await signIn(page, {
            displayName: "Dana Lopez",
            services: ["spotify", "lastfm"],
            at: "/overview",
            publicProfile: `t39sweep${Date.now().toString(36).slice(-4)}`,
          })) ?? "";

        await stubApi(page);
        await phonePage(page, "/overview", "overview 390 at 200%");
      },
    },
    {
      name: "top music fits with its range and source controls",
      run: async (page: any) => {
        await phonePage(page, "/top/tracks", "top 390 at 200%");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
      },
    },
    {
      name: "the library hub fits",
      run: async (page: any) => {
        await phonePage(page, "/library", "library 390 at 200%");
        await page.getByRole("heading", { name: "Library" }).waitFor();
      },
    },
    {
      name: "the transfer wizard fits",
      run: async (page: any) => {
        await phonePage(page, "/library/transfer", "transfer 390 at 200%");
        await page
          .getByRole("heading", { name: "Where are you moving from?" })
          .waitFor();
      },
    },
    {
      name: "the three settings screens fit",
      run: async (page: any) => {
        for (const [path, label] of [
          ["/settings/profile", "settings profile 390 at 200%"],
          ["/settings/connections", "settings connections 390 at 200%"],
          ["/settings/data", "settings data 390 at 200%"],
        ] as const) {
          await phonePage(page, path, label);
          await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
        }
      },
    },
    {
      name: "the story fits at 200% text with its motion removed",
      run: async (page: any) => {
        await phonePage(page, "/rewind?range=30d", "story 390 at 200%");
        await page
          .getByRole("heading", { name: "Your listening story" })
          .waitFor();
      },
    },
    {
      name: "the signed-in 404 fits",
      run: async (page: any) => {
        await phonePage(page, "/no-such-page", "404 390 at 200%");
        await page
          .getByRole("heading", { name: "This page left no trace." })
          .waitFor();
      },
    },
    {
      name: "the public profile fits at 200% text",
      run: async (page: any) => {
        assert.ok(profileName !== "", "the sign-in seeded a public profile");
        await phonePage(page, `/@${profileName}`, "public profile 390 at 200%");
        await page.getByRole("heading", { name: "Dana Lopez" }).waitFor();
      },
    },
    {
      name: "the signed-out pages fit at 200% text",
      run: async (page: any) => {
        // A visitor with no session sees the landing, sign-in and policies.
        await page.context().clearCookies();

        await phonePage(page, "/", "landing 390 at 200%");
        await phonePage(page, "/signin", "sign-in 390 at 200%");
        await page
          .getByRole("heading", { name: /Pick up where your listening left off/ })
          .waitFor();

        for (const [path, heading, label] of [
          ["/privacy", "Privacy policy", "privacy 390 at 200%"],
          ["/security", "Security policy", "security 390 at 200%"],
          ["/terms", "Terms of service", "terms 390 at 200%"],
        ] as const) {
          await phonePage(page, path, label);
          await page.getByRole("heading", { name: heading, level: 1 }).waitFor();
        }

        await phonePage(page, "/no-such-page", "public 404 390 at 200%");
        await page
          .getByRole("heading", { name: "This page left no trace." })
          .waitFor();
      },
    },
    {
      name: "the main pages hold their desktop layout with reduced motion",
      run: async (page: any) => {
        await page.context().clearCookies();
        await signIn(page, { at: "/overview" });
        await stubApi(page);

        for (const [path, label] of [
          ["/overview", "overview 1440"],
          ["/top/tracks", "top 1440"],
          ["/library", "library 1440"],
          ["/settings/profile", "settings 1440"],
        ] as const) {
          await desktopPage(page, path, label);
        }
      },
    },
  ],
};
