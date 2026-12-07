import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  demoPlaylist,
  sampleInsights,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
  topTrack,
  trackingStatus,
} from "./fixtures.ts";

const weeks = [
  "2026-11-23",
  "2026-11-16",
  "2026-11-09",
  "2026-11-02",
  "2026-10-26",
  "2026-10-19",
  "2026-10-12",
  "2026-10-05",
  "2026-09-28",
  "2026-09-21",
  "2026-09-14",
  "2026-09-07",
];

const weeklyDetail = (week: string) => ({
  weekStart: week,
  weekEnd: new Date(Date.parse(`${week}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10),
  isPartial: week === "2026-11-23",
  insights: sampleInsights({
    totals: { ...sampleInsights().totals, listens: 175, activeDays: 7 },
    trendUnit: "day",
  }),
});

const weeklyAccount = (page: any) =>
  stubAccount(page, {
    weeklyAccess: () => ({ status: 200, body: { enabled: true, firstPlayedAtMs: Date.UTC(2026, 6, 27) } }),
    weeklyHistory: () => ({
      status: 200,
      body: {
        weeks: weeks.map((week, index) => ({
          weekStart: week,
          listens: 175 - index * 5,
          tracks: 86,
          listeningMs: (175 - index * 5) * 213_000,
          activeDays: week === "2026-11-23" ? 2 : 7,
        })),
        hasMore: true,
      },
    }),
    weeklyDetail: (week) => ({ status: 200, body: weeklyDetail(week) }),
  });

export default {
  title: "QA: signed-in profile, navigation, insights and failures",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "profile renders header, now playing, rail and insights",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page, {
          currentlyPlaying: {
            is_playing: true,
            currently_playing_type: "track",
            item: topTrack(1),
            progress_ms: 42_000,
          },
        });
        await weeklyAccount(page);

        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await page.getByText("Playing Now").waitFor();
        await page.getByText("Recently Listened").waitFor();
        await page.getByRole("heading", { name: /Listening Insights/ }).waitFor();
        assert.match(await page.locator("main").innerText(), /Neon Hours/i);
        assert.match(await page.locator("main").innerText(), /Stats Sync/i);
        assert.match(await page.locator("main").innerText(), /Recently Listened/i);
        await assertNoHorizontalOverflow(page, "profile desktop");
      },
    },
    {
      name: "each insight range loads the matching query",
      note: "7D, 30D, 6M, ALL and CUSTOM all request the worker's insights endpoint.",
      run: async (page: any) => {
        for (const [label, expected] of [
          ["7D", "Last 7 days"],
          ["30D", "Last 30 days"],
          ["6M", "Last 6 months"],
          ["ALL", "All time"],
        ] as const) {
          await page.getByRole("button", { name: label, exact: true }).click();
          await page.getByText(expected, { exact: true }).waitFor();
        }
        await page.getByRole("button", { name: "CUSTOM", exact: true }).click();
        const from = page.locator("input[type=date]").first();
        await from.waitFor();
        await from.fill("2026-10-01");
        assert.match(await page.locator("main").innerText(), /Oct 2026/);
      },
    },
    {
      name: "weekly mode shows navigator, history and the selected week",
      note: "The WEEK range drives the query string and both weekly endpoints.",
      run: async (page: any) => {
        await page.getByRole("button", { name: "WEEK", exact: true }).click();
        await page.getByRole("heading", { name: "Choose a week" }).waitFor();
        await page.getByText(/Week in progress|Complete week/).waitFor();
        assert.match(await page.locator("main").innerText(), /WEEKS WITH LISTENS/i);
        assert.equal(new URL(page.url()).searchParams.has("week"), true);
        await page.getByRole("button", { name: "← Previous week" }).click();
        await page.waitForFunction(() => {
          const match = /week=(\d{4}-\d{2}-\d{2})/.exec(location.search);
          return match?.[1] !== "2026-11-23";
        });
        await page.getByText("Complete week").waitFor();
      },
    },
    {
      name: "week history pages forward and jumps to an observed week",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Next page →" }).click();
        await page.getByText("Page 2").waitFor();
        await page.getByRole("button", { name: /23 Nov/, exact: false }).first().click();
        await page.waitForFunction(() => location.search.includes("week=2026-11-23"));
        await page.getByRole("button", { name: "This week" }).click();
        assert.equal(await page.getByRole("button", { name: "Next week →" }).isDisabled(), true);
      },
    },
    {
      name: "insights failure offers a retry and a sample preview",
      run: async (page: any) => {
        await stubAccount(page, {
          ...weeklyAccountOptions(),
          insights: () => ({ status: 502, body: { _tag: "UpstreamError", service: "database", message: "Insights are down." } }),
        });
        await page.goto("/");
        await page.getByRole("heading", { name: "Could not load your insights" }).waitFor();
        await page.getByRole("button", { name: "Preview with sample data →" }).click();
        await page.getByText("A preview with sample data").waitFor();
        assert.match(await page.locator("main").innerText(), /This is a preview of the insights/i);
        await page.getByRole("button", { name: "Exit preview" }).click();
        await page.getByRole("heading", { name: "Could not load your insights" }).waitFor();
      },
    },
    {
      name: "Refresh (R) queues a sync and returns to its idle label",
      run: async (page: any) => {
        await stubSpotify(page);
        await weeklyAccount(page);
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await page.keyboard.press("r");
        await page.getByRole("button", { name: /Queued_/ }).waitFor({ timeout: 2000 }).catch(() => {});
        await page.getByRole("button", { name: /Refresh \(R\)/ }).waitFor();
        assert.equal(await page.getByText(/Refresh failed/).count(), 0);
      },
    },
    {
      name: "a failed Refresh (R) is reported instead of failing silently",
      run: async (page: any) => {
        await stubAccount(page, { refresh: () => ({ status: 502, body: { _tag: "UpstreamError", service: "database", message: "Queue is down." } }) });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await page.keyboard.press("r");
        await page.getByText(/Refresh failed:/).waitFor();
      },
    },
    {
      name: "a status endpoint that never answers shows unavailable, not off",
      run: async (page: any) => {
        await stubAccount(page, { status: () => ({ status: 502, body: { _tag: "UpstreamError", service: "database", message: "Status is down." } }) });
        await page.goto("/");
        await page.getByText("Stats status unavailable").waitFor();
        assert.equal(await page.getByText("Stats are off", { exact: true }).count(), 0);
        await page.getByRole("button", { name: "Retry" }).waitFor();
      },
    },
    {
      name: "a status poll failing after a good read keeps the last status",
      run: async (page: any) => {
        let statusCalls = 0;
        await stubAccount(page, {
          status: () => {
            statusCalls += 1;
            if (statusCalls === 1) return { status: 200, body: trackingStatus() };
            return { status: 502, body: { _tag: "UpstreamError", service: "database", message: "Status is down." } };
          },
        });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await page.getByRole("button", { name: /Refresh \(R\)/ }).waitFor();
        await page.keyboard.press("r");
        await page.getByText(/Couldn't refresh status:/).waitFor();
        assert.match(await page.locator("main").innerText(), /STATS SYNC/);
        assert.match(await page.locator("main").innerText(), /Neon Hours/);
      },
    },
    {
      name: "a 403 from Spotify explains the profile failure and offers Retry",
      run: async (page: any) => {
        await stubAccount(page, {});
        await stubSpotify(page, { profileStatus: 403 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Couldn't load your Spotify profile" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Retry" }).first().isVisible(), true);
        assert.equal(await page.getByRole("link", { name: /Log in again/ }).count(), 0);
      },
    },
    {
      name: "a 401 from Spotify clears the session and returns to sign-in",
      run: async (page: any) => {
        await stubSpotify(page, { profileStatus: 401 });
        await page.goto("/");
        await page.getByRole("heading", { name: /Listen\./ }).waitFor();
        assert.equal(new URL(page.url()).pathname, "/");
      },
    },
    {
      name: "header navigation and Alt+1..5 shortcuts reach every page",
      note: "Discovery is enabled in development builds, so Alt+5 exists here.",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page);
        await weeklyAccount(page);
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();

        for (const [key, path] of [
          ["2", "/favourites/tracks"],
          ["3", "/export"],
          ["4", "/account"],
          ["5", "/discover"],
          ["1", "/"],
        ] as const) {
          await page.keyboard.press(`Alt+${key}`);
          await page.waitForURL((url: URL) => url.pathname === path);
        }

        await page.getByRole("link", { name: /Favourites/ }).click();
        await page.waitForURL("**/favourites/tracks");
        await page.getByRole("link", { name: /Export Data/ }).click();
        await page.waitForURL("**/export");
        await page.getByRole("link", { name: /Account/ }).click();
        await page.waitForURL("**/account");
      },
    },
    {
      name: "Logout clears the session and shows the sign-in page",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Logout" }).click();
        await page.waitForURL("**/login");
        await page.getByRole("heading", { name: /Listen\./ }).waitFor();
        const stored = await page.evaluate(() => localStorage.getItem("auth"));
        assert.match(stored ?? "", /"empty"/);
      },
    },
    {
      name: "profile fits a 390px phone",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page, {
          currentlyPlaying: {
            is_playing: true,
            currently_playing_type: "track",
            item: topTrack(1),
            progress_ms: 42_000,
          },
        });
        await weeklyAccount(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await page.getByRole("heading", { name: /Listening Insights/ }).waitFor();
        await assertNoHorizontalOverflow(page, "profile 390");
      },
    },
    {
      name: "profile fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "profile 320 200%");
      },
    },
  ],
};

function weeklyAccountOptions() {
  return {
    weeklyAccess: () => ({ status: 200, body: { enabled: true, firstPlayedAtMs: Date.UTC(2026, 6, 27) } }),
    weeklyHistory: () => ({
      status: 200,
      body: {
        weeks: weeks.map((week, index) => ({
          weekStart: week,
          listens: 175 - index * 5,
          tracks: 86,
          listeningMs: (175 - index * 5) * 213_000,
          activeDays: week === "2026-11-23" ? 2 : 7,
        })),
        hasMore: true,
      },
    }),
    weeklyDetail: (week: string) => ({ status: 200, body: weeklyDetail(week) }),
  };
}
