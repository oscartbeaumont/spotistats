import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  json,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * Top music (T30): tracks, artists and albums from history or a service's own
 * ranking, with paging, the keyboard shortcuts and the help popover.
 *
 * The worker's API is stubbed with fictional rows (`/api/stats/*`), so the
 * scenario never touches a music service. Signing in still goes through the
 * development session, and the linked Spotify identity makes the source
 * selector show that service.
 */

const total = 412;

const covers = ["#FF6B4A", "#3B7C8C", "#E8A33D", "#7B5BC4", "#4F8A5B", "#A97B55", "#4A6FA5", "#C77B6B", "#5E7B57", "#5B6FA8", "#B56A7A", "#B98236"].map(
  (from, index) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="#F4F1EA"/></linearGradient></defs><rect width="40" height="40" fill="url(#g)"/></svg>`,
    )}`,
);

const tracks = [
  ["Neon Hours", "Low Season", 42, "spotify"],
  ["Paper Satellites", "Paper Satellites", 36, "spotify"],
  ["Soft Static", "Mira Vale", 30, "apple-music"],
  ["Afterimage", "Soft Static", 24, "spotify"],
  ["Night Bus Home", "Northbound", 18, "spotify"],
  ["Half Light", "Mira Vale", 16, "spotify"],
  ["Empty Platform", "Northbound", 14, "apple-music"],
  ["Slow Weather", "Low Season", 13, "spotify"],
  ["Tape Hiss", "Soft Static", 11, "spotify"],
  ["Blue Hour", "Paper Satellites", 9, "spotify"],
  ["Sunday Static", "Mira Vale", 8, "apple-music"],
  ["Low Season (Reprise)", "Low Season", 6, "spotify"],
] as const;

const artists = [
  ["Low Season", 63],
  ["Mira Vale", 48],
  ["Soft Static", 35],
  ["Paper Satellites", 31],
  ["Northbound", 24],
  ["Half Light", 18],
  ["Empty Platform", 14],
  ["Slow Weather", 12],
  ["Tape Hiss", 10],
  ["Blue Hour", 9],
  ["Sunday Static", 8],
  ["Afterimage", 6],
] as const;

const albums = [
  ["Neon Hours", "Low Season", 42],
  ["Paper Satellites", "Paper Satellites", 36],
  ["Soft Static", "Mira Vale", 30],
  ["Afterimage", "Soft Static", 24],
  ["Night Bus Home", "Northbound", 18],
  ["Half Light", "Mira Vale", 16],
  ["Empty Platform", "Northbound", 14],
  ["Slow Weather", "Low Season", 13],
  ["Tape Hiss", "Soft Static", 11],
  ["Blue Hour", "Paper Satellites", 9],
  ["Sunday Static", "Mira Vale", 8],
  ["Low Season (Reprise)", "Low Season", 6],
] as const;

const indexOf = (value: number) => (value - 1) % 12;

const rowOf = (kind: string, index: number, source: string) => {
  const position = indexOf(index);
  const history = source === "history";

  if (kind === "artists") {
    const [name, listens] = artists[position] ?? artists[0];

    return {
      type: "artist",
      // A history artist has no single service link; a ranking does.
      service: history ? null : source,
      name,
      imageUrl: covers[position],
      externalUrl: history ? null : `https://open.spotify.com/artist/${position}`,
      listens: history ? listens : null,
      tracks: history ? 12 : null,
    };
  }

  if (kind === "albums") {
    const [name, artist, listens] = albums[position] ?? albums[0];

    return {
      type: "album",
      service: history ? null : source,
      name,
      artistNames: artist,
      imageUrl: covers[position],
      externalUrl: history ? null : `https://open.spotify.com/album/${position}`,
      listens: history ? listens : null,
      tracks: history ? 12 : null,
    };
  }

  const [name, artist, listens, service] = tracks[position] ?? tracks[0];

  return {
    type: "track",
    service: history ? service : source,
    trackId: `track-${index}`,
    name,
    artistNames: artist,
    album: name,
    imageUrl: covers[position],
    externalUrl: `https://open.spotify.com/track/track-${index}`,
    listens: history ? listens : null,
  };
};

interface TopRequest {
  readonly kind: string;
  readonly source: string;
  readonly range: string;
  readonly offset: number;
}

const recordings: TopRequest[] = [];

const insights = {
  generatedAt: 1_800_000_000_000,
  totals: {
    listens: 1734,
    tracks: total,
    artists: 96,
    listeningMs: 12_000_000,
    activeDays: 12,
    newTracks: 14,
    firstPlayedAtMs: 1_700_000_000_000,
    lastPlayedAtMs: 1_800_000_000_000,
  },
  streak: { current: 3, longest: 7, longestEndedOn: null },
  hours: Array.from({ length: 24 }, () => 0),
  weekdays: [0, 0, 0, 0, 0, 0, 0],
  trend: [],
  trendUnit: "day",
  topTracks: [],
  topArtists: [],
  onePlayTracks: 0,
  lateNightListens: 0,
  busiestDay: null,
};

/** Stubs the two reads the page makes, and records the top requests. */
async function stubStats(page: any, delayMs = 0) {
  await page.route("**/api/stats/insights*", (route: any) =>
    route.fulfill({ json: insights }),
  );

  await page.route("**/api/stats/top/*", async (route: any) => {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    const url = new URL(route.request().url());
    const search = url.searchParams;
    const kind = url.pathname.split("/").pop() ?? "tracks";
    const source = search.get("source") ?? "history";
    const range = search.get("range") ?? "all";
    const offset = Number(search.get("offset") ?? 0);
    const limit = Number(search.get("limit") ?? 12);

    recordings.push({ kind, source, range, offset });

    const count = Math.max(0, Math.min(limit, total - offset));
    const rows = Array.from({ length: count }, (_, index) =>
      rowOf(kind, offset + index + 1, source),
    );
    const nextOffset = offset + count < total ? offset + count : null;

    return route.fulfill({
      json: {
        kind,
        source,
        rows,
        hasMore: nextOffset !== null,
        nextOffset,
        total: offset === 0 ? total : null,
      },
    });
  });
}

const rows = (page: any) => page.locator("ol > li");

const lastRecording = () => recordings[recordings.length - 1];

export default {
  title: "QA: top music lists, sources, paging and keyboard",
  baseUrl: "http://127.0.0.1:5331",
  steps: [
    {
      name: "signs in with Spotify linked and stubs the stats reads",
      run: async (page: any) => {
        await stubStats(page);
        await signIn(page, { services: ["spotify"], at: "/top/tracks" });
        await page.getByRole("heading", { name: "Top music" }).waitFor();
      },
    },
    {
      name: "the loading card is shaped like the list it replaces",
      run: async (page: any) => {
        await page.unroute("**/api/stats/top/*");
        await stubStats(page, 1_500);
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();

        const skeletonRows = page.locator(
          'section[aria-busy="true"] [aria-hidden="true"] > div.grid:not(.hidden)',
        );

        await skeletonRows.first().waitFor();
        assert.equal(await skeletonRows.count(), 12);
        assert.equal(
          await page
            .locator(
              'section[aria-busy="true"] [aria-hidden="true"] > div.border-t',
            )
            .count(),
          1,
          "the skeleton carries the counting footer",
        );

        const skeletonHeight = await skeletonRows
          .first()
          .evaluate((row: HTMLElement) => row.getBoundingClientRect().height);

        await page.waitForFunction(
          () => document.querySelectorAll("ol > li").length === 12,
        );

        const loadedHeight = await page
          .locator("ol > li")
          .first()
          .evaluate((row: HTMLElement) => row.getBoundingClientRect().height);

        assert.ok(
          Math.abs(skeletonHeight - loadedHeight) <= 2,
          `skeleton row ${skeletonHeight}px, loaded row ${loadedHeight}px`,
        );

        await page.unroute("**/api/stats/top/*");
        await stubStats(page);
      },
    },
    {
      name: "renders the first page of tracks with plays and services",
      run: async (page: any) => {
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
        assert.equal(lastRecording().kind, "tracks");
        assert.equal(lastRecording().source, "history");
        assert.equal(lastRecording().range, "30d");
        assert.equal(await rows(page).count(), 12);

        const first = rows(page).first();
        assert.match((await first.textContent()) ?? "", /Neon Hours/);
        assert.match((await first.textContent()) ?? "", /42/);
        assert.match((await first.textContent()) ?? "", /Spotify/);
        await page.getByText("Showing 12 of 412 tracks").waitFor();

        // The desktop rail repeats the range totals from the insights read.
        if ((await page.getByRole("complementary").count()) > 0) {
          assert.match((await page.getByRole("complementary").textContent()) ?? "", /1,734/);
        }
      },
    },
    {
      name: "range shortcuts refetch and move the active segment",
      run: async (page: any) => {
        recordings.length = 0;
        const sixMonths = page.waitForResponse(
          (response: any) =>
            response.url().includes("/api/stats/top/") &&
            response.url().includes("range=6m"),
        );
        await page.keyboard.press("2");
        await sixMonths;
        await page.waitForFunction(
          () => document.querySelector('[data-slot="segmented-control-item"][data-checked]')?.textContent === "6 months",
        );
        assert.equal(lastRecording().range, "6m");
        assert.equal(await rows(page).count(), 12);

        recordings.length = 0;
        const allTime = page.waitForResponse(
          (response: any) =>
            response.url().includes("/api/stats/top/") &&
            response.url().includes("range=all"),
        );
        await page.keyboard.press("4");
        await allTime;
        await page.waitForFunction(
          () => document.querySelector('[data-slot="segmented-control-item"][data-checked]')?.textContent === "All time",
        );
        assert.equal(lastRecording().range, "all");
      },
    },
    {
      name: "J/K and the arrow keys move focus along the rows",
      run: async (page: any) => {
        await page.keyboard.press("j");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "top-row-0");
        await page.keyboard.press("ArrowDown");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "top-row-1");
        await page.keyboard.press("k");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "top-row-0");
        await page.keyboard.press("ArrowUp");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "top-row-0");
      },
    },
    {
      name: "Enter opens the focused row in a new tab",
      run: async (page: any) => {
        const popupPromise = page.waitForEvent("popup");
        await page.keyboard.press("Enter");
        const popup = await popupPromise;
        await popup.waitForLoadState("domcontentloaded").catch(() => {});
        assert.match(popup.url(), /open\.spotify\.com\/track\/track-1/);
        await popup.close();
      },
    },
    {
      name: "T cycles through tracks, artists and albums",
      run: async (page: any) => {
        recordings.length = 0;
        await page.keyboard.press("t");
        await page.waitForURL((url: URL) => url.pathname === "/top/artists");
        await page.getByRole("region", { name: "Top artists" }).waitFor();
        assert.equal(lastRecording().kind, "artists");
        assert.match((await rows(page).first().textContent()) ?? "", /Low Season/);
        assert.match((await rows(page).first().textContent()) ?? "", /63/);

        await page.keyboard.press("t");
        await page.waitForURL((url: URL) => url.pathname === "/top/albums");
        await page.getByRole("region", { name: "Top albums" }).waitFor();
        assert.equal(lastRecording().kind, "albums");
      },
    },
    {
      name: "Load more appends the next page and keeps the earlier rows",
      run: async (page: any) => {
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
        await page.getByRole("button", { name: "Load more" }).click();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 24);
        await page.getByText("Showing 24 of 412 tracks").waitFor();
        assert.equal(await rows(page).nth(0).textContent().then((text: string | null) => text?.includes("Neon Hours")), true);
        assert.equal(await rows(page).nth(12).textContent().then((text: string | null) => text?.includes("Neon Hours")), true);
      },
    },
    {
      name: "a failed first page is retryable",
      run: async (page: any) => {
        let fail = true;
        await page.unroute("**/api/stats/top/*");
        await page.route("**/api/stats/top/*", async (route: any) => {
          if (fail) {
            await route.fulfill({ status: 502, json: { error: { status: 502 } } });

            return;
          }

          const url = new URL(route.request().url());
          const kind = url.pathname.split("/").pop() ?? "tracks";
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const limit = Number(url.searchParams.get("limit") ?? 12);
          const count = Math.max(0, Math.min(limit, total - offset));

          return route.fulfill({
            json: {
              kind,
              source: "history",
              rows: Array.from({ length: count }, (_, index) =>
                rowOf(kind, offset + index + 1, "history"),
              ),
              hasMore: offset + count < total,
              nextOffset: offset + count < total ? offset + count : null,
              total: offset === 0 ? total : null,
            },
          });
        });

        await page.goto("/top/tracks");
        await page.getByRole("alert").getByText("Could not load top music").waitFor();
        fail = false;
        await page.getByRole("button", { name: "Retry" }).click();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
      },
    },
    {
      name: "Spotify's ranking appears for a connected service and has no play counts",
      run: async (page: any) => {
        await page.unroute("**/api/stats/top/*");
        await page.unroute("**/api/stats/insights*");
        await stubStats(page);
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
        recordings.length = 0;

        const ranking = page.waitForResponse(
          (response: any) =>
            response.url().includes("/api/stats/top/") &&
            response.url().includes("source=spotify"),
        );
        await page.getByRole("combobox", { name: "Source" }).click();
        await page.getByRole("option", { name: "Spotify's ranking" }).click();
        await ranking;

        await page.waitForFunction(
          () => document.querySelector("ol > li")?.textContent?.includes("Neon Hours") ?? false,
        );
        assert.equal(lastRecording().source, "spotify");
        const first = (await rows(page).first().textContent()) ?? "";
        assert.match(first, /Neon Hours/);
        assert.doesNotMatch(first, /42/);
        if ((await page.getByRole("complementary").count()) > 0) {
          assert.match(
            (await page.getByRole("complementary").textContent()) ?? "",
            /Spotify's ranking/,
          );
        }

        // A native ranking has no one-year period, so that segment is disabled.
        const year = page.locator('[data-slot="segmented-control-item"]', { hasText: "1 year" });
        assert.equal(await year.getAttribute("aria-disabled"), "true");
      },
    },
    {
      name: "? opens the keyboard shortcut help",
      run: async (page: any) => {
        // A focused control has the keyboard first: the source combobox keeps
        // "?" for itself, while the page itself opens the help.
        await page.getByRole("combobox", { name: "Source" }).focus();
        await page.keyboard.press("?");
        assert.equal(
          await page.getByRole("dialog", { name: "Keyboard shortcuts" }).count(),
          0,
        );

        await page.getByRole("heading", { name: "Top music" }).click();
        await page.keyboard.press("?");
        await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
        await page.getByText("Next row").waitFor();
        await page.getByText("Open the selected row").waitFor();
      },
    },
    {
      name: "fits a 390px phone",
      run: async (page: any) => {
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
        await assertNoHorizontalOverflow(page, "top 390");
      },
    },
    {
      name: "fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll("ol > li").length === 12);
        await setFontScale(page, 200);

        // The document can stay at 320 while a fixed-width control is clipped
        // off the left edge, so check the source trigger's actual box too.
        const sourceBox = await page.evaluate(() => {
          const trigger = document.querySelector('[data-slot="select-trigger"]');
          const box = trigger?.getBoundingClientRect();

          return box
            ? {
                left: box.left,
                right: box.right,
                innerWidth: window.innerWidth,
              }
            : null;
        });
        assert.ok(sourceBox, "the Source select is rendered");
        assert.ok(
          sourceBox && sourceBox.left >= 0 && sourceBox.right <= sourceBox.innerWidth,
          `Source select must stay inside the viewport: ${JSON.stringify(sourceBox)}`,
        );

        await assertNoHorizontalOverflow(page, "top 320 at 200%");
      },
    },
    {
      name: "an unsafe stored URL gets no link and no open action",
      run: async (page: any) => {
        await page.unroute("**/api/stats/top/*");
        await page.route("**/api/stats/top/*", (route: any) =>
          route.fulfill({
            json: {
              kind: "tracks",
              source: "history",
              rows: [
                {
                  type: "track",
                  service: "spotify",
                  trackId: "unsafe",
                  name: "Unsafe Row",
                  artistNames: "Mira Vale",
                  album: null,
                  imageUrl: null,
                  externalUrl: "javascript:alert(1)",
                  listens: 3,
                },
              ],
              hasMore: false,
              nextOffset: null,
              total: 1,
            },
          }),
        );

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
        await page.getByText("Unsafe Row").waitFor();

        assert.equal(await page.locator("ol > li a").count(), 0);

        // Enter on the selected row must not open the stored value either.
        await page.keyboard.press("j");

        const popupPromise = page
          .waitForEvent("popup", { timeout: 700 })
          .catch(() => null);

        await page.keyboard.press("Enter");
        assert.equal(await popupPromise, null);
      },
    },
  ],
};