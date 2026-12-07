import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  sampleInsights,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
} from "./fixtures.ts";

const card = (page: any, index: number, count = 7) =>
  page.getByRole("dialog").getByLabel(`Card ${index} of ${count}`);

export default {
  title: "QA: full-screen listening story",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "profile story link opens the full-screen dialog",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page);
        await stubAccount(page, { insights: () => ({ status: 200, body: sampleInsights() }) });
        await page.goto("/");
        await page.getByRole("link", { name: "▶ Play your stats" }).click();
        await page.waitForURL("**/story?range=all");
        await page.getByRole("dialog", { name: "Your listening story" }).waitFor();
        await page.getByLabel("Card 1 of 8").waitFor();
        await page.getByRole("button", { name: "Pause" }).waitFor();
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close story");
      },
    },
    {
      name: "arrow keys step through cards and back",
      run: async (page: any) => {
        await page.keyboard.press("ArrowRight");
        await page.getByLabel("Card 2 of 8").waitFor();
        await page.keyboard.press("ArrowRight");
        await page.getByLabel("Card 3 of 8").waitFor();
        await page.keyboard.press("ArrowLeft");
        await page.getByLabel("Card 2 of 8").waitFor();
        assert.match(await page.getByRole("dialog").innerText(), /TIME WITH MUSIC/i);
      },
    },
    {
      name: "tap zones and keyboard pause controls agree",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Next", exact: true }).click({ position: { x: 200, y: 300 } });
        await page.getByLabel("Card 3 of 8").waitFor();
        await page.getByRole("button", { name: "Previous", exact: true }).click({ position: { x: 40, y: 300 } });
        await page.getByLabel("Card 2 of 8").waitFor();
        await page.keyboard.press("p");
        await page.getByRole("button", { name: "Play" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Play" }).getAttribute("aria-pressed"), "true");
        await page.keyboard.press("p");
        await page.getByRole("button", { name: "Pause" }).waitFor();
      },
    },
    {
      name: "Escape closes back to the dashboard",
      run: async (page: any) => {
        await page.keyboard.press("Escape");
        await page.waitForURL((url: URL) => url.pathname === "/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
      },
    },
    {
      name: "a paused story stays put and resumes by itself",
      run: async (page: any) => {
        await page.clock.install();
        await page.goto("/story?range=month");
        await page.getByLabel("Card 1 of 8").waitFor();
        await page.keyboard.press("p");
        await page.clock.runFor(10_000);
        await page.getByLabel("Card 1 of 8").waitFor();
        await page.keyboard.press("p");
        await page.clock.runFor(6_200);
        await page.getByLabel("Card 2 of 8").waitFor();
      },
    },
    {
      name: "the loading fallback also has a close control",
      note: "Insights is held open, so the story shows its loading state rather than a broken card.",
      run: async (page: any) => {
        await stubAccount(page, { insights: () => new Promise(() => {}) });
        await page.goto("/story?range=month");
        await page.getByRole("button", { name: "Close story" }).waitFor();
        await page.getByRole("dialog", { name: "Your listening story" }).waitFor();
      },
    },
    {
      name: "an empty range offers the other ranges",
      run: async (page: any) => {
        await stubAccount(page, { insights: () => ({ status: 200, body: sampleInsights({ totals: { ...sampleInsights().totals, listens: 0, listeningMs: 0, firstPlayedAtMs: null, lastPlayedAtMs: null } }) }) });
        await page.goto("/story?range=week");
        await page.getByRole("link", { name: "Last 30 days" }).waitFor();
        await page.getByRole("link", { name: "All time" }).waitFor();
      },
    },
    {
      name: "story fits a 390px phone",
      run: async (page: any) => {
        await stubAccount(page, { insights: () => ({ status: 200, body: sampleInsights() }) });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/story?range=month");
        await page.getByLabel("Card 1 of 8").waitFor();
        await assertNoHorizontalOverflow(page, "story 390");
      },
    },
    {
      name: "story fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/story?range=month");
        await page.getByLabel("Card 1 of 8").waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "story 320 200%");
      },
    },
  ],
};
