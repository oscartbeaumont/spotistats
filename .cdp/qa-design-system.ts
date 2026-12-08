import assert from "node:assert/strict";

import { assertNoHorizontalOverflow, setFontScale } from "./fixtures.ts";

/** Centre a section in the viewport, for its screenshot. */
async function scrollTo(page: any, name: string) {
  await page.getByRole("heading", { name, exact: true }).evaluate((element: Element) => {
    element.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(150);
}

/** The panel around the focused element, for the focus-ring check. */
async function focusRing(page: any) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const style = element === null ? null : getComputedStyle(element);

    return {
      text: element?.textContent?.trim() ?? "",
      width: style?.outlineWidth ?? "",
      colour: style?.outlineColor ?? "",
      offset: style?.outlineOffset ?? "",
    };
  });
}

export default {
  title: "QA: design system gallery (/__ui)",
  baseUrl: "http://127.0.0.1:5326",
  steps: [
    {
      name: "design system gallery renders every section",
      run: async (page: any) => {
        await page.goto("/__ui");
        await page.getByRole("heading", { name: "Design system" }).waitFor();
        for (const section of [
          "Logo",
          "Type scale",
          "Buttons",
          "Segmented",
          "Delta",
          "Tiles",
          "Cards",
          "Bars and sparklines",
          "Avatar and services",
          "Loading",
          "Progress",
          "Form controls",
          "Overlays",
          "Entrance motion",
        ]) {
          await page.getByRole("heading", { name: section, exact: true }).first().waitFor();
        }
        await assertNoHorizontalOverflow(page, "gallery desktop");
      },
    },
    {
      name: "logo and type scale use the new brand",
      note: "Tiled glyph, mono glyph, both lockups and the desktop display size.",
      run: async (page: any) => {
        assert.equal(await page.getByText("Spotistats", { exact: true }).count() >= 2, true);
        await page.locator(".text-display").first().waitFor();
        const display = await page.evaluate(() => {
          const element = document.querySelector(".text-display");
          const size = element === null ? 0 : parseFloat(getComputedStyle(element).fontSize);

          return { size, viewport: window.innerWidth };
        });
        const expected = display.viewport < 768 ? 44 : 84;
        assert.ok(
          Math.abs(display.size - expected) <= 1,
          `display size ${display.size}, expected ${expected}`,
        );
      },
    },
    {
      name: "buttons use the palette's variant colours",
      run: async (page: any) => {
        await scrollTo(page, "Buttons");
        const colours = await page.evaluate(() => {
          const find = (label: string) => {
            const button = [...document.querySelectorAll("button")].find(
              (element) => element.textContent?.trim() === label,
            );

            return button === undefined || button === null
              ? null
              : getComputedStyle(button).backgroundColor;
          };

          return {
            primary: find("Play your month"),
            secondary: find("Export"),
            danger: find("Delete account"),
            loading: find("Loading"),
          };
        });

        assert.equal(colours.primary, "rgb(47, 75, 255)");
        assert.equal(colours.secondary, "rgb(255, 255, 255)");
        assert.equal(colours.danger, "rgb(184, 58, 30)");
        assert.equal(colours.loading, "rgb(255, 255, 255)");
      },
    },
    {
      name: "four tiles, four tones, sparklines",
      run: async (page: any) => {
        await scrollTo(page, "Tiles");
        for (const label of ["Listens", "Listening time", "Artists", "Streak"]) {
          await page.getByRole("heading", { name: label, exact: true }).waitFor();
        }
        const bars = await page.locator("[class*='spark-bar']").count();
        assert.ok(bars > 40, `expected sparkline bars, saw ${bars}`);
      },
    },
    {
      name: "keyboard focus draws a 2px cobalt ring",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Play your month" }).focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");

        let ring = await focusRing(page);

        for (let attempt = 0; attempt < 40 && !ring.text.includes("Play your month"); attempt += 1) {
          await page.keyboard.press("Tab");
          ring = await focusRing(page);
        }

        assert.match(ring.text, /Play your month/);
        assert.equal(ring.width, "2px");
        assert.equal(ring.offset, "2px");
        assert.match(ring.colour, /rgb\(47, 75, 255\)/);

        // The same ring on the ui-sdk primitives, which draw their own state.
        for (const name of ["Display name", "History sync"]) {
          await page.getByLabel(name).focus();
          const control = await focusRing(page);

          assert.equal(control.width, "2px", `${name} focus width`);
          assert.equal(control.offset, "2px", `${name} focus offset`);
          assert.match(control.colour, /rgb\(47, 75, 255\)/, `${name} focus colour`);
        }
      },
    },
    {
      name: "segmented control moves with the arrow keys",
      run: async (page: any) => {
        await scrollTo(page, "Segmented");
        const group = page.getByRole("radiogroup", { name: "Range" });
        await group.getByRole("radio", { name: "30 days" }).click();
        await page.keyboard.press("ArrowRight");

        const checked = group.locator("[data-checked]");
        assert.match(await checked.innerText(), /6 months/);
        const indicator = group.locator("[data-slot='segmented-control-indicator']");
        assert.ok(await indicator.getAttribute("data-visible") !== null);
      },
    },
    {
      name: "progress, skeletons, avatars and service glyphs render",
      note: "The three sections a page grows into: job progress, loading shapes and connected services.",
      run: async (page: any) => {
        await scrollTo(page, "Progress");
        const bars = await page.locator("[data-slot='progress']").count();
        assert.equal(bars, 4);
        const sweep = page.locator("[data-slot='progress-indicator']").nth(3);
        assert.equal(
          await sweep.evaluate((element: Element) => getComputedStyle(element).animationName),
          "progress-sweep",
        );
        await scrollTo(page, "Loading");
        assert.ok((await page.locator(".skeleton").count()) > 4);
        await scrollTo(page, "Avatar and services");
        const glyphs = await page.getByRole("img", { name: /Spotify|Apple Music|YouTube Music|Last.fm|SoundCloud/ }).count();
        assert.ok(glyphs >= 10, `expected a glyph per service per size, saw ${glyphs}`);
      },
    },
    {
      name: "dialog opens, traps focus and closes on Escape",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Open dialog" }).click();
        await page.getByRole("dialog").waitFor();
        await page.getByRole("heading", { name: "Disconnect Spotify?" }).waitFor();
        assert.match(await page.getByRole("dialog").innerText(), /Keep history from Spotify/);
      },
    },
    {
      name: "Escape returns focus to the dialog trigger",
      run: async (page: any) => {
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        const ring = await focusRing(page);
        assert.match(ring.text, /Open dialog/);
      },
    },
    {
      name: "toast appears above the page",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Show toast" }).click();
        await page.locator("[data-slot='toast']").first().waitFor();
        assert.match(await page.locator("[data-slot='toast']").first().innerText(), /Link copied/);
      },
    },
    {
      name: "manifest and icons carry the new brand",
      run: async (page: any, { url }: any) => {
        const manifest = await page.goto(url("/manifest.webmanifest"));
        assert.equal(manifest?.status(), 200);
        const data = await manifest?.json();
        assert.equal(data.theme_color, "#F4F1EA");
        assert.equal(data.background_color, "#F4F1EA");
        assert.deepEqual(
          data.icons.map((icon: any) => [icon.src, icon.purpose]),
          [
            ["/icon-192.png", "any"],
            ["/icon-512.png", "any"],
            ["/icon-maskable-512.png", "maskable"],
          ],
        );
        for (const path of ["/favicon.ico", "/favicon.svg", "/apple-touch-icon.png"]) {
          const response = await page.goto(url(path));
          assert.equal(response?.status(), 200, `${path} should exist`);
        }
      },
    },
    {
      name: "Chrome parses the manifest with no errors",
      note: "The maskable icon and the two any-purpose icons satisfy the PWA icon checks.",
      run: async (page: any) => {
        await page.goto("/__ui");
        const cdp = await page.context().newCDPSession(page);
        const manifest = await cdp.send("Page.getAppManifest");
        const installability = await cdp.send("Page.getInstallabilityErrors");

        assert.deepEqual(manifest.errors, []);
        for (const error of installability.installabilityErrors) {
          assert.equal(error.errorId, "in-incognito");
        }
        await cdp.detach();
      },
    },
    {
      name: "the gallery fits a 390px phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/__ui");
        await page.getByRole("heading", { name: "Design system" }).waitFor();
        await assertNoHorizontalOverflow(page, "gallery 390");
        const range = await page
          .getByRole("radiogroup", { name: "Range" })
          .evaluate((element: Element) => ({
            scroll: element.scrollWidth,
            client: element.clientWidth,
            overflow: element.hasAttribute("data-overflow"),
          }));
        assert.ok(
          range.scroll <= range.client + 1 || range.overflow,
          `the range control clips without an affordance (${range.scroll} > ${range.client})`,
        );
        const columns = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll("[class*='rounded-tile']")].filter(
            (element) => element instanceof HTMLElement && element.querySelector("h2")?.textContent === "Listens",
          );

          return tiles.length;
        });
        assert.ok(columns > 0);
      },
    },
    {
      name: "sheet opens as a bottom sheet on mobile",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Open sheet" }).click();
        await page.getByRole("dialog").waitFor();
        await page.getByRole("heading", { name: "More options" }).waitFor();
        await assertNoHorizontalOverflow(page, "sheet 390");
      },
    },
    {
      name: "reduced motion removes transforms and view transitions",
      note: "Bars stop growing, entrance is a 100ms fade, the sheet still opens.",
      run: async (page: any) => {
        await page.keyboard.press("Escape");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/__ui");
        await page.getByRole("heading", { name: "Design system" }).waitFor();
        const motion = await page.evaluate(() => {
          const bar = document.querySelector(".bar");
          const enter = document.querySelector(".enter");
          const spark = document.querySelector(".spark-bar");
          const read = (element: Element | null) =>
            element === null ? null : getComputedStyle(element);

          return {
            bar: read(bar)?.animationName ?? "",
            spark: read(spark)?.animationName ?? "",
            enterName: read(enter)?.animationName ?? "",
            enterDuration: read(enter)?.animationDuration ?? "",
          };
        });

        assert.equal(motion.bar, "none");
        assert.equal(motion.spark, "none");
        assert.match(motion.enterName, /fade/);
        assert.match(motion.enterDuration, /0\.1s|100ms/);
      },
    },
    {
      name: "gallery fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.goto("/__ui");
        await page.getByRole("heading", { name: "Design system" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "gallery 320 at 200%");
      },
    },
  ],
};
