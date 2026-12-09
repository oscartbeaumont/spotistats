import assert from "node:assert/strict";

import { assertNoHorizontalOverflow, setFontScale } from "./fixtures.ts";

/**
 * The rebuild banner.
 *
 * `ANNOUNCEMENT` is a Worker var, so each step serves the value the worker
 * would publish instead of changing the deployment.
 */

const announcement =
  "Spotistats is being rebuilt on Tuesday 9 December, 10:00 UTC. It will be offline for about an hour, and you will need to sign in again afterwards. Your history is safe.";

const banner = (page: any) => page.getByRole("complementary", { name: "Announcement" });

const dismiss = (page: any) => page.getByRole("button", { name: /dismiss/i });

/** Serves `text` as the published announcement for the rest of the step. */
async function publish(page: any, text: string) {
  await page.route("**/announcement.json", (route: any) =>
    route.fulfill({ json: { announcement: text } }),
  );
}

export default {
  title: "QA: rebuild announcement banner",
  baseUrl: "http://127.0.0.1:5327",
  steps: [
    {
      name: "shows the announcement the worker publishes",
      run: async (page: any) => {
        await publish(page, announcement);
        await page.goto("/signin");
        await page.getByRole("heading", { name: /Pick up where your listening/ }).waitFor();
        await banner(page).waitFor();
        assert.match(await banner(page).innerText(), /being rebuilt on Tuesday 9 December/);
        await dismiss(page).waitFor();
        await assertNoHorizontalOverflow(page, "announcement desktop");
      },
    },
    {
      name: "dismisses for this browser and stays dismissed after a reload",
      note: "The text itself is remembered, so a new announcement shows again.",
      run: async (page: any) => {
        await publish(page, announcement);
        await page.evaluate(() => localStorage.removeItem("ss-announcement-dismissed"));
        await page.goto("/signin");
        await dismiss(page).click();
        await banner(page).waitFor({ state: "detached" });
        await page.reload();
        await page.getByRole("heading", { name: /Pick up where your listening/ }).waitFor();
        await page.waitForLoadState("networkidle");
        assert.equal(await banner(page).count(), 0);
        await page.evaluate(() => localStorage.removeItem("ss-announcement-dismissed"));
      },
    },
    {
      name: "stays in the flow at 390px and 200% text",
      note: "A fixed bar would cover most of the screen; in the flow it scrolls away.",
      run: async (page: any) => {
        await publish(page, announcement);
        await page.evaluate(() => localStorage.removeItem("ss-announcement-dismissed"));
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/signin");
        await banner(page).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "announcement 390 200%");
        const position = await page.evaluate(() => {
          const bar = document.querySelector('aside[aria-label="Announcement"]');
          return bar ? getComputedStyle(bar).position : null;
        });
        assert.notEqual(position, "fixed", "the bar must not cover the page");
        await dismiss(page).waitFor();
      },
    },
    {
      name: "stays hidden when the var is empty",
      run: async (page: any) => {
        await publish(page, "");
        await page.goto("/signin");
        await page.getByRole("heading", { name: /Pick up where your listening/ }).waitFor();
        await page.waitForLoadState("networkidle");
        assert.equal(await banner(page).count(), 0);
      },
    },
  ],
};