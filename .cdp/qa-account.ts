import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
  trackingStatus,
} from "./fixtures.ts";

/** Every action button must end inside the card it belongs to. */
async function assertCardButtonsInside(page: any, label: string) {
  const outside = await page.evaluate(() => {
    const found: Array<Record<string, unknown>> = [];

    for (const card of document.querySelectorAll("main section.grid > div.contents > div")) {
      const cardRect = card.getBoundingClientRect();
      const limit =
        cardRect.right -
        Number.parseFloat(getComputedStyle(card).borderRightWidth);

      for (const button of card.querySelectorAll("button")) {
        const rect = button.getBoundingClientRect();

        if (rect.right > limit + 1) {
          found.push({
            text: (button.textContent ?? "").trim(),
            buttonRight: Math.round(rect.right),
            cardBorderRight: Math.round(limit),
          });
        }
      }
    }

    return found;
  });

  assert.deepEqual(outside, [], `${label}: buttons past their card ${JSON.stringify(outside)}`);
}

let allowRefresh = false;

const disabled = () => trackingStatus({
  enabled: false,
  disabledAt: Date.now(),
  consentedAt: null,
  lastSuccessAt: null,
  lastPlayedAtMs: null,
  listenCount: 0,
  recent: [],
});

export default {
  title: "QA: account stats controls, deletion and exports",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "account shows enabled stats with consent and sync dates",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page);
        await stubAccount(page);
        await page.goto("/account");
        await page.getByRole("heading", { name: "Account" }).waitFor();
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        assert.match(await page.locator("main").innerText(), /LISTENS TRACKED/i);
        assert.equal(await page.getByRole("button", { name: /Disable Stats/ }).isVisible(), true);
        await assertNoHorizontalOverflow(page, "account desktop");
      },
    },
    {
      name: "disabled stats offer the connect action instead",
      run: async (page: any) => {
        await stubAccount(page, { status: () => ({ status: 200, body: disabled() }) });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Disabled" }).waitFor();
        assert.equal(await page.getByRole("button", { name: /Connect Spotify Stats/ }).isVisible(), true);
        assert.equal(await page.getByRole("button", { name: /Disable Stats/ }).count(), 0);
      },
    },
    {
      name: "disabling keeps the new state when the follow-up read fails",
      note: "The DELETE returns the disabled status; the page then warns that its refresh failed.",
      run: async (page: any) => {
        let deleted = false;
        await stubAccount(page, {
          status: () => deleted && !allowRefresh
            ? { status: 502, body: { _tag: "UpstreamError", service: "database", message: "Status is down." } }
            : { status: 200, body: deleted ? disabled() : trackingStatus() },
          disable: () => { deleted = true; return { status: 200, body: disabled() }; },
        });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        await page.getByRole("button", { name: /Disable Stats/ }).click();
        await page.getByText(/Stats were disabled, but the page couldn't refresh:/).waitFor();
        await page.getByRole("heading", { name: "Disabled" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Retry" }).isVisible(), true);
      },
    },
    {
      name: "the retry after a successful disable clears the warning",
      run: async (page: any) => {
        allowRefresh = true;
        await page.getByRole("button", { name: "Retry" }).click();
        await page.waitForTimeout(800);
        assert.equal(await page.getByText(/Stats were disabled, but the page couldn't refresh:/).count(), 0);
      },
    },
    {
      name: "Delete Site Data confirms, then shows the emptied account",
      run: async (page: any) => {
        let accountDeleted = false;
        await stubAccount(page, {
          status: () => ({ status: 200, body: accountDeleted ? disabled() : trackingStatus() }),
          deleteData: () => { accountDeleted = true; return { status: 200, body: disabled() }; },
        });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        let message = "";
        page.once("dialog", async (dialog: any) => {
          message = dialog.message();
          await dialog.accept();
        });
        await page.getByRole("button", { name: "Delete Site Data" }).click();
        await page.getByRole("heading", { name: "Disabled" }).waitFor();
        assert.match(message, /Delete all Spotistats account data/);
        assert.equal(await page.getByText("Listening stats disabled.").count(), 0);
      },
    },
    {
      name: "JSON export downloads the listening history",
      run: async (page: any) => {
        await stubAccount(page, { status: () => ({ status: 200, body: trackingStatus() }) });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        const downloadPromise = page.waitForEvent("download");
        await page.getByRole("button", { name: /Download JSON/ }).click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), "spotistats-listening-data.json");
        const text = await readFile(await download.path() as string, "utf8");
        const parsed = JSON.parse(text);
        assert.equal(parsed.spotifyUserId, "cdp-demo");
        assert.equal(parsed.listens[0].trackName, "Neon Hours");
      },
    },
    {
      name: "CSV export downloads the same history as a table",
      run: async (page: any) => {
        const downloadPromise = page.waitForEvent("download");
        await page.getByRole("button", { name: /Download CSV/ }).click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), "spotistats-listening-data.csv");
        assert.match(await readFile(await download.path() as string, "utf8"), /played_at,track_name/);
      },
    },
    {
      name: "account fits a 390px phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        await assertNoHorizontalOverflow(page, "account 390");
      },
    },
    {
      name: "account fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "account 320 200%");
        await assertCardButtonsInside(page, "account 320 200%");
      },
    },
    {
      name: "account cards keep their buttons inside at 390px 200% text",
      note: "The five action buttons shrink with the viewport so none pokes past its card border.",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/account");
        await page.getByRole("heading", { name: "Enabled" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "account 390 200%");
        await assertCardButtonsInside(page, "account 390 200%");
      },
    },
  ],
};
