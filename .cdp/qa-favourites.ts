import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  savedAlbum,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
  topTrack,
} from "./fixtures.ts";

const pageOf = (items: unknown[], next: string | null, offset: number) => ({
  items,
  next,
  total: 120,
  limit: 50,
  offset,
});

const tracks = (offset: number) =>
  pageOf(
    Array.from({ length: 50 }, (_, index) => topTrack(offset + index + 1)),
    offset + 50 < 120 ? `https://api.spotify.com/v1/me/top/tracks?limit=50&offset=${offset + 50}&time_range=short_term` : null,
    offset,
  );

const albums = (offset: number) =>
  pageOf(
    Array.from({ length: 50 }, (_, index) => ({ album: savedAlbum(offset + index + 1) })),
    offset + 50 < 120 ? `https://api.spotify.com/v1/me/albums?limit=50&offset=${offset + 50}` : null,
    offset,
  );

const rows = (page: any) => page.locator('[id^="favourite-"]');

export default {
  title: "QA: favourites lists, keyboard, paging and save data",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "top tracks render with the first range selected",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page, { topTracks: tracks });
        await stubAccount(page);
        await page.goto("/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        await page.getByRole("button", { name: /^Month/ }).waitFor();
        assert.equal(await rows(page).count(), 50);
        assert.equal(await page.getByRole("button", { name: /^Month/ }).isVisible(), true);
      },
    },
    {
      name: "range keys 1/2/3 refetch and move the active tab",
      note: "Each range is a separate Spotify time_range request.",
      run: async (page: any) => {
        const medium = page.waitForResponse((response: any) => response.url().includes("time_range=medium_term"));
        await page.keyboard.press("2");
        await medium;
        assert.match(await page.getByRole("button", { name: /6 Months/ }).getAttribute("class") ?? "", /bg-\[#1DB954\]/);
        const long = page.waitForResponse((response: any) => response.url().includes("time_range=long_term"));
        await page.keyboard.press("3");
        await long;
        assert.match(await page.getByRole("button", { name: /All Time/ }).getAttribute("class") ?? "", /bg-\[#1DB954\]/);
        const short = page.waitForResponse((response: any) => response.url().includes("time_range=short_term"));
        await page.keyboard.press("1");
        await short;
        assert.equal(await rows(page).count(), 50);
      },
    },
    {
      name: "J/K and arrows move the highlight and real focus together",
      run: async (page: any) => {
        await page.keyboard.press("j");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "favourite-1");
        const selectedClass = await page.locator("#favourite-1").getAttribute("class");
        assert.match(selectedClass ?? "", /bg-\[#0a0a0a\]/);
        await page.keyboard.press("ArrowDown");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "favourite-2");
        await page.keyboard.press("k");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "favourite-1");
        await page.keyboard.press("ArrowUp");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "favourite-0");
      },
    },
    {
      name: "Enter opens the focused row in a new tab",
      run: async (page: any) => {
        const popupPromise = page.waitForEvent("popup");
        await page.keyboard.press("Enter");
        const popup = await popupPromise;
        await popup.waitForLoadState("domcontentloaded").catch(() => {});
        assert.match(popup.url(), /open\.spotify\.com\/track\/demo1/);
        await popup.close();
      },
    },
    {
      name: "T switches to Saved Albums and back",
      run: async (page: any) => {
        await page.keyboard.press("t");
        await page.getByRole("heading", { name: "Saved Albums" }).waitFor();
        assert.equal(await rows(page).count(), 8);
        await page.keyboard.press("t");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
      },
    },
    {
      name: "scrolling to the sentinel appends the next page",
      run: async (page: any) => {
        await page.evaluate(() => { document.body.scrollTop = document.body.scrollHeight; });
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 100);
        assert.equal(await rows(page).count(), 100);
        await page.evaluate(() => { document.body.scrollTop = document.body.scrollHeight; });
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 120);
      },
    },
    {
      name: "a failure loading more keeps the rows and offers Retry",
      note: "The third page fails only; earlier rows must stay.",
      run: async (page: any) => {
        await page.route("https://api.spotify.com/v1/me/top/tracks*", async (route: any) => {
          const url = new URL(route.request().url());
          const offset = Number(url.searchParams.get("offset") ?? 0);
          if (offset > 0) {
            return route.fulfill({ status: 502, json: { error: { status: 502 } } });
          }
          return route.fulfill({ json: tracks(offset) });
        });
        await page.goto("/favourites/tracks");
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 50);
        await page.evaluate(() => { document.body.scrollTop = document.body.scrollHeight; });
        await page.getByText(/Loading more failed:/).waitFor({ timeout: 10_000 });
        assert.ok((await rows(page).count()) >= 50);
        assert.equal(await page.getByRole("button", { name: "Retry" }).isVisible(), true);
      },
    },
    {
      name: "a stale paging error from an old range is not shown",
      note: "The failing page 2 request is still in flight when the range changes.",
      run: async (page: any) => {
        await page.route("https://api.spotify.com/v1/me/top/tracks*", async (route: any) => {
          const url = new URL(route.request().url());
          const offset = Number(url.searchParams.get("offset") ?? 0);
          if (offset > 0) {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            return route.fulfill({ status: 502, json: { error: { status: 502 } } });
          }
          return route.fulfill({ json: tracks(offset) });
        });
        await page.goto("/favourites/tracks");
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 50);
        await page.evaluate(() => { document.body.scrollTop = document.body.scrollHeight; });
        await page.getByRole("button", { name: "6 Months" }).click();
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 50);
        await page.waitForTimeout(4_000);
        assert.equal(await page.getByText(/Loading more failed:/).count(), 0);
      },
    },
    {
      name: "a failed first page is retryable from the keyboard",
      run: async (page: any) => {
        let failFirst = true;
        await page.route("https://api.spotify.com/v1/me/top/tracks*", async (route: any) => {
          if (failFirst) return route.fulfill({ status: 502, json: { error: { status: 502 } } });
          return route.fulfill({ json: tracks(0) });
        });
        await page.goto("/favourites/tracks");
        await page.getByText("COULD NOT LOAD_").waitFor({ timeout: 10_000 });
        const retry = page.getByRole("button", { name: "Retry" });
        await retry.focus();
        failFirst = false;
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 50);
      },
    },
    {
      name: "Save Data withholds Saved Albums until Load anyway",
      note: "navigator.connection.saveData is defined before the app starts.",
      run: async (page: any) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "connection", {
            configurable: true,
            value: { saveData: true },
          });
        });
        let albumRequests = 0;
        await page.route("https://api.spotify.com/v1/me/albums*", async (route: any) => {
          albumRequests += 1;
          const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
          return route.fulfill({ json: albums(offset) });
        });
        await page.goto("/favourites/albums");
        await page.getByText("DATA SAVER ON_").waitFor();
        assert.equal(albumRequests, 0);
        assert.equal(await page.getByText("Saved Albums aren't loaded while your browser's Data Saver is on.").isVisible(), true);
        await page.getByRole("button", { name: "Load anyway" }).click();
        await page.waitForFunction(() => document.querySelectorAll('[id^="favourite-"]').length >= 50);
        assert.ok(albumRequests >= 1);
      },
    },
    {
      name: "favourites fit a 390px phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        await assertNoHorizontalOverflow(page, "favourites 390");
      },
    },
    {
      name: "favourites fit 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "favourites 320 200%");
      },
    },
  ],
};
