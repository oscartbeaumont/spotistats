import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  installConfig,
  setFontScale,
} from "./fixtures.ts";

interface Config {
  readonly services: Record<string, { readonly enabled: boolean }>;
}

const configOf = (page: any): Promise<Config> =>
  page.evaluate(() => fetch("/api/config").then((response) => response.json()));

const enabledCount = (config: Config): number =>
  Object.values(config.services).filter((service) => service.enabled).length;

const scrollTo = async (page: any, selector: string) => {
  await page.locator(selector).evaluate((element: Element) => {
    element.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(800);
};

export default {
  title: "QA: landing page, service flags, sample account and mobile layout",
  baseUrl: "http://127.0.0.1:5328",
  steps: [
    {
      name: "the hero renders the pitch, the live mosaic and the primary action",
      run: async (page: any) => {
        await page.context().clearCookies();
        // Pin the documented pre-launch flags: Spotify live, the rest waiting.
        // A dev run with every service enabled would offer the picker instead.
        await installConfig(page);
        const response = await page.goto("/");
        assert.equal(response?.status(), 200);

        await page
          .getByRole("heading", { name: /Your listening, kept and explained/i })
          .waitFor();
        await page.getByText(/Weekly stats and a story for every month/).first().waitFor();
        await page.getByRole("link", { name: /Explore a sample account/ }).first().waitFor();
        assert.match(await page.title(), /Spotistats/);

        const config = await configOf(page);
        const label = enabledCount(config) > 1 ? "Get started" : "Connect Spotify";
        await page.getByRole("link", { name: label }).first().waitFor();

        // The mosaic is the real Tile/NowPlayingCard pair, hidden from AT.
        await page.locator('[aria-label="Now playing"]').first().waitFor();
        await page.getByText("Neon Hours").first().waitFor();
        assert.equal(await page.locator("main h1").count(), 1);

        // The hero numbers count up on first load; the report should show the
        // fixture's final values, not a frame in the middle.
        await page.waitForTimeout(1200);

        await assertNoHorizontalOverflow(page, "landing hero 1440");
      },
    },
    {
      name: "the services strip reads the flags and every service has a status",
      run: async (page: any) => {
        await scrollTo(page, "#landing-services");
        const config = await configOf(page);
        const live = enabledCount(config);

        const items = page
          .locator("section[aria-labelledby='landing-services'] li")
          .filter({ hasText: /Available|Planned/ });
        assert.equal(await items.count(), 5, "one row per service in the contract");

        const available = await page.getByText("Available", { exact: true }).count();
        assert.equal(available, live, "Available count matches /api/config");

        if (live > 0) {
          const first = page.getByRole("link", { name: /Sign in with/ }).first();
          assert.equal(await first.getAttribute("href"), "/signin");
        }
      },
    },
    {
      name: "several live services open the service picker instead of one button",
      note: "With one service the hero links straight to sign-in; with more, it opens a picker that lists only the enabled services.",
      run: async (page: any) => {
        await installConfig(page, {
          services: {
            "apple-music": { enabled: true },
            "youtube-music": { enabled: true },
          },
        });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await page
          .getByRole("heading", { name: /Your listening, kept and explained/i })
          .waitFor();

        const start = page
          .getByRole("button", { name: "Get started", exact: true })
          .first();
        await start.waitFor();
        assert.equal(
          await page.getByRole("link", { name: "Connect Spotify", exact: true }).count(),
          0,
          "more than one service chooses a service first",
        );

        await start.click();
        const dialog = page.getByRole("dialog", { name: "Choose a service" });
        await dialog.waitFor();
        for (const service of ["Spotify", "Apple Music", "YouTube Music"]) {
          await dialog.getByRole("button", { name: new RegExp(service) }).waitFor();
        }
        assert.equal(
          await dialog.getByRole("button", { name: /Last\.fm/ }).count(),
          0,
          "a disabled service is never offered",
        );
      },
    },
    {
      name: "the picker closes, and the documented flags return for the layout steps",
      run: async (page: any) => {
        await page.keyboard.press("Escape");

        // Restore the documented pre-launch flags for the layout steps below.
        await installConfig(page);
        await page.goto("/");
        await page
          .getByRole("heading", { name: /Your listening, kept and explained/i })
          .waitFor();
        await page.getByRole("link", { name: "Connect Spotify" }).first().waitFor();
      },
    },
    {
      name: "the features bento",
      run: async (page: any) => {
        await page.getByRole("heading", { name: /Everything your streaming app forgets/i }).waitFor();
        await scrollTo(page, "#features");
        await page.getByRole("heading", { name: "Every day, compared" }).waitFor();
        await page.getByRole("heading", { name: "Your month, as a story" }).waitFor();
        await page.getByRole("heading", { name: "Top music, any range" }).waitFor();
        await page.getByRole("heading", { name: "Week by week" }).waitFor();
      },
    },
    {
      name: "the three steps",
      run: async (page: any) => {
        await scrollTo(page, "#how-it-works");
        await page.getByRole("heading", { name: /Three steps, then it runs itself/i }).waitFor();
        await page.getByRole("heading", { name: "Connect a service" }).waitFor();
      },
    },
    {
      name: "the privacy band",
      run: async (page: any) => {
        await scrollTo(page, "#privacy");
        await page.getByRole("heading", { name: "Opt-in only" }).waitFor();
        await page.getByRole("heading", { name: "Open source, no AI" }).waitFor();
      },
    },
    {
      name: "the final call to action and footer",
      run: async (page: any) => {
        await scrollTo(page, "#start");
        await page.getByRole("link", { name: "Privacy", exact: true }).last().waitFor();
      },
    },
    {
      name: "Explore a sample account opens a read-only overview with the sample banner",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await page.getByRole("link", { name: /Explore a sample account/ }).first().click();
        await page.waitForURL((url: URL) => url.searchParams.get("sample") === "1");
        await page.waitForTimeout(1200);

        await page.getByText("Sample data. Sign in to see yours.").waitFor();
        await page.getByRole("heading", { name: /plays, .* artists, one year of listening/i }).waitFor();
        await page.getByText("Listens by month").waitFor();
        await page.getByText("Top tracks").waitFor();

        // Read-only: no range picker, no input and no mutating control.
        assert.equal(await page.getByRole("radiogroup").count(), 0);
        assert.equal(await page.locator("input, select, textarea").count(), 0);

        await assertNoHorizontalOverflow(page, "sample overview 1440");
      },
    },
    {
      name: "the tablet hero at 768",
      run: async (page: any) => {
        await page.setViewportSize({ width: 768, height: 1024 });
        await page.goto("/");
        await page.getByRole("heading", { name: /Your listening, kept and explained/i }).waitFor();
        await page.waitForTimeout(1200);
        await assertNoHorizontalOverflow(page, "landing 768");
        await page.getByRole("link", { name: /Explore a sample account/ }).first().waitFor();
      },
    },
    {
      name: "the tablet bento at 768",
      run: async (page: any) => {
        await scrollTo(page, "#features");
        await page.getByRole("heading", { name: "Every day, compared" }).waitFor();
        await page.getByRole("heading", { name: "Week by week" }).waitFor();
        await assertNoHorizontalOverflow(page, "features 768");
      },
    },
    {
      name: "the sample is still correct at 390 with a single column",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/?sample=1");
        await page.getByText("Sample data. Sign in to see yours.").waitFor();
        await page.waitForTimeout(1200);
        await assertNoHorizontalOverflow(page, "sample overview 390");
      },
    },
    {
      name: "the mobile hero keeps the wordmark, Sign in and Get started",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: /Your listening, kept and explained/i }).waitFor();
        await page.waitForTimeout(1200);

        assert.equal(
          await page.locator("nav[aria-label='Landing']").isVisible(),
          false,
          "section links are desktop-only",
        );
        await page.getByRole("link", { name: "Get started", exact: true }).first().waitFor();
        await page.getByRole("link", { name: "Connect Spotify" }).first().waitFor();

        await assertNoHorizontalOverflow(page, "landing 390");
      },
    },
    {
      name: "the mobile mosaic and service rows",
      run: async (page: any) => {
        await page.locator('[aria-label="Now playing"]').first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(700);
        await assertNoHorizontalOverflow(page, "mosaic 390");

        await scrollTo(page, "#landing-services");
        await page.getByText("Works with what you already use").waitFor();
      },
    },
    {
      name: "the landing fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/");
        await page.getByRole("heading", { name: /Your listening, kept and explained/i }).waitFor();
        await page.waitForTimeout(1200);
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "landing 320 at 200%");

        // The document is clipped, so the body is the element that would
        // actually scroll sideways; measure it as well on this long page.
        const bodyOverflow = await page.evaluate(() => ({
          scrollWidth: document.body.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        assert.ok(
          bodyOverflow.scrollWidth <= bodyOverflow.innerWidth + 1,
          `landing body 320 at 200%: ${bodyOverflow.scrollWidth} > ${bodyOverflow.innerWidth}`,
        );

        await setFontScale(page, 100);
      },
    },
    {
      name: "reduced motion removes the drift and the scroll reveal",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/");
        await page.getByRole("heading", { name: /Your listening, kept and explained/i }).waitFor();

        const motion = await page.evaluate(() => {
          const enter = document.querySelector(".enter");
          const reveal = document.querySelector(".reveal");

          return {
            enter: enter === null ? null : getComputedStyle(enter).animationName,
            reveal: reveal === null ? null : getComputedStyle(reveal).animationName,
          };
        });

        assert.notEqual(motion.enter, null);
        assert.notEqual(motion.enter, "enter", "hero tiles do not drift");
        assert.equal(motion.reveal, "none", "scroll reveal is off");
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
  ],
};
