import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  json,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: motion and polish (T36).
 *
 * Every check here is a property of the running page, not of a screenshot:
 * which properties animate, whether the pill slides with a transform, whether
 * the tiles retarget instead of re-growing, and what reduced motion removes.
 * The recorder wraps `Element.prototype.animate`, so a Web Animations call is
 * asserted exactly when it happens instead of being caught mid-flight.
 *
 * Catalogue coverage: page load (1), numbers (4), bars and their retarget (3,
 * 5), pill (8), page change (7), hover (7), reduced motion (17), 320px and
 * 200% text (5 of the checklist). The rest are covered elsewhere: bar and
 * sparkline growth by qa-design-system, the job progress entrance and review
 * collapse by qa-transfer, toasts and the sheet by qa-overview and
 * qa-settings, the landing reveal by qa-landing, and every page's layout at
 * both widths by its own scenario.
 */

const day = 86_400_000;

const dayKeys = (start: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${start}T00:00:00Z`) + index * day)
      .toISOString()
      .slice(0, 10),
  );

const listens30 = [
  41, 68, 54, 82, 74, 49, 38, 57, 88, 102, 91, 64, 52, 46, 39, 35, 48, 74,
  106, 96, 78, 70, 55, 66, 84, 79, 61, 58, 63, 72,
];

const previous30 = [
  38, 60, 51, 74, 66, 44, 34, 52, 79, 94, 85, 58, 47, 41, 36, 32, 44, 68,
  98, 88, 72, 64, 50, 60, 76, 71, 56, 52, 57, 65,
];

const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const listens6 = [820, 940, 1010, 1180, 1290, 1450];
const previous6 = [760, 880, 960, 1100, 1210, 1300];

const cover = (background: string, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" rx="10" fill="${background}"/><text x="12" y="104" font-family="monospace" font-size="16" fill="#121212">${label}</text></svg>`,
  )}`;

/** The overview's contract shape, with the range picking the numbers. */
function insights(unit: "day" | "month") {
  const daily = unit === "day";
  const buckets = daily ? dayKeys("2026-11-09", 30) : months;
  const listens = daily ? listens30 : listens6;
  const previous = daily ? previous30 : previous6;
  const total = listens.reduce((sum, value) => sum + value, 0);

  return {
    generatedAt: Date.now(),
    totals: {
      listens: total,
      tracks: daily ? 412 : 1480,
      artists: daily ? 96 : 214,
      listeningMs: Math.round(total * 190_000),
      activeDays: daily ? 30 : 6,
      newTracks: daily ? 37 : 148,
      firstPlayedAtMs: Date.now() - 400 * day,
      lastPlayedAtMs: Date.now(),
    },
    streak: { current: 12, longest: 31, longestEndedOn: "2026-11-16" },
    hours: Array.from({ length: 24 }, (_, hour) =>
      hour === 12 ? 210 : 8 + ((hour * 37) % 140),
    ),
    weekdays: [220, 240, 260, 280, 320, 360, 300],
    trend: buckets.map((bucket, index) => ({
      bucket,
      listens: listens[index] ?? 0,
      listeningMs: (listens[index] ?? 0) * 190_000,
    })),
    trendUnit: unit,
    topTracks: [
      {
        trackId: "neon-hours",
        name: "Neon Hours",
        artistNames: "Low Season",
        imageUrl: cover("#FF6B4A", "NEON"),
        externalUrl: null,
        listens: 42,
      },
      {
        trackId: "paper-satellites",
        name: "Paper Satellites",
        artistNames: "Paper Satellites",
        imageUrl: cover("#2F4BFF", "PAPE"),
        externalUrl: null,
        listens: 36,
      },
    ],
    topArtists: [
      { name: "Low Season", listens: 61, tracks: 31 },
      { name: "Mira Vale", listens: 53, tracks: 26 },
    ],
    onePlayTracks: 186,
    lateNightListens: Math.round(total * 0.18),
    busiestDay: {
      date: daily ? "2026-11-21" : "2026-11",
      listens: daily ? 106 : 1450,
    },
    previous: {
      fromMs: Date.now() - 60 * day,
      toMs: Date.now() - 30 * day,
      listens: daily ? 1543 : 6210,
      tracks: daily ? 412 : 1480,
      artists: daily ? 93 : 208,
      listeningMs: Math.round(total * 180_000),
      activeDays: daily ? 21 : 6,
      streak: { current: 8, longest: 28 },
      trend: previous,
    },
  };
}

const nowPlaying = {
  service: "spotify",
  title: "Neon Hours",
  artists: ["Low Season"],
  imageUrl: cover("#FF6B4A", "NEON"),
  progressMs: 72_000,
  durationMs: 228_000,
  isPlaying: true,
};

async function installRoutes(page: any) {
  await page.route("**/api/stats/insights**", async (route: any) => {
    const url = new URL(route.request().url());

    await route.fulfill(json(insights(url.searchParams.get("range") === "6m" ? "month" : "day")));
  });

  await page.route("**/api/now-playing", async (route: any) => {
    await route.fulfill(json(nowPlaying));
  });
}

/** Records every Web Animations call with its keyframes and duration. */
async function recordAnimations(page: any) {
  await page.evaluate(() => {
    const w = window as any;

    if (w.__motionPatched === true) {
      w.__motion.length = 0;

      return;
    }

    w.__motionPatched = true;
    w.__motion = [];
    const original = Element.prototype.animate;

    Element.prototype.animate = function (
      this: Element,
      keyframes: any,
      options: any,
    ) {
      w.__motion.push({
        slot: this.getAttribute("data-slot"),
        className: this.getAttribute("class") ?? "",
        keyframes: JSON.parse(JSON.stringify(keyframes)),
        duration: typeof options === "number" ? options : (options?.duration ?? null),
        easing: typeof options === "number" ? null : (options?.easing ?? null),
      });

      return original.call(this, keyframes, options);
    };
  });
}

/** The layout properties no animation is allowed to touch. */
const layoutProperties = [
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "inset",
  "margin",
  "padding",
  "min-width",
  "max-width",
  "font-size",
];

/** Every property the animations currently in flight animate. */
async function animatedProperties(page: any) {
  return page.evaluate(() => {
    const properties: string[] = [];

    for (const animation of document.getAnimations()) {
      const effect = animation.effect as KeyframeEffect | null;

      for (const frame of effect?.getKeyframes() ?? []) {
        for (const key of Object.keys(frame)) {
          if (["offset", "computedOffset", "easing", "composite"].includes(key)) {
            continue;
          }

          properties.push(key);
        }
      }
    }

    return properties;
  });
}

const tileValue = (page: any, label: string) =>
  page.evaluate((name: string) => {
    const tile = [...document.querySelectorAll("main section")].find(
      (section) => section.querySelector("h2")?.textContent === name,
    );

    // The tile layers an invisible final value under the animated one; read
    // only the animated layer.
    return (tile?.querySelector("[data-tile-value]")?.textContent ?? "").trim();
  }, label);

const digits = (value: string) => Number(value.replace(/[^0-9.]/g, ""));

export default {
  title: "QA: motion and polish",
  baseUrl: "http://127.0.0.1:5337",
  steps: [
    {
      name: "the document load fades its sections up in order",
      run: async (page: any) => {
        await signIn(page);
        await installRoutes(page);
        await page.goto("/", { waitUntil: "domcontentloaded" });

        const entrance = await page.evaluate(() => {
          const marked = document.documentElement.hasAttribute("data-page-enter");
          // The first two top-level sections: the range bar, then the
          // headline-and-tiles block.
          const sections = [...document.querySelectorAll("main > *")].slice(0, 3);

          return {
            marked,
            names: sections.map((section) => getComputedStyle(section).animationName),
            delays: sections.map(
              (section) => getComputedStyle(section).animationDelay,
            ),
          };
        });

        assert.equal(entrance.marked, true, "the server HTML marks the page load");
        assert.deepEqual(
          entrance.names,
          ["enter", "enter", "enter"],
          `every top-level section enters (${entrance.names.join(", ")})`,
        );
        assert.equal(entrance.delays[0], "0s");
        assert.equal(entrance.delays[1], "0.04s");
        assert.equal(entrance.delays[2], "0.08s");

        // The marker is for the document load only; a later client navigation
        // is a view transition and must not fade its incoming page up.
        await page.waitForFunction(
          () => !document.documentElement.hasAttribute("data-page-enter"),
          undefined,
          { timeout: 5_000 },
        );
      },
    },
    {
      name: "a range change animates only transform and opacity",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
        );

        const properties = await animatedProperties(page);

        for (const property of properties) {
          assert.ok(
            !layoutProperties.includes(property),
            `a range change must not animate ${property} (saw ${properties.join(", ")})`,
          );
        }
      },
    },
    {
      name: "the range pill slides with a transform, never with layout",
      run: async (page: any) => {
        const transitions = await page.evaluate(() => {
          const pill = document.querySelector('[data-slot="segmented-control-indicator"]');

          return pill === null
            ? null
            : {
                property: getComputedStyle(pill).transitionProperty,
                origin: getComputedStyle(pill).transformOrigin,
              };
        });

        assert.notEqual(transitions, null, "the pill is in the page");
        assert.ok(
          !/top|left|width|height/.test(transitions.property),
          `the pill does not transition its box (${transitions.property})`,
        );
        assert.match(transitions.origin, /^0px (\d+(\.\d+)?px|50%)|left/);

        await recordAnimations(page);
        await page.getByRole("radio", { name: "30 days" }).click();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("this month") ===
            true,
        );

        const motion = await page.evaluate(() => (window as any).__motion);

        const slide = motion.find(
          (entry: any) =>
            entry.slot === "segmented-control-indicator" &&
            entry.keyframes.some((frame: any) => typeof frame.transform === "string"),
        );

        assert.ok(slide !== undefined, "the pill is animated with a transform");
        assert.equal(slide.duration, 280, "the pill moves in the enter duration, like a nav pill");
      },
    },
    {
      name: "the tiles and bars retarget instead of re-growing",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
        );

        // The value moves the short way: it is neither still the old total nor
        // already the new one 120ms in, and lands by 600ms.
        const start = digits(await tileValue(page, "Listens"));
        await page.waitForTimeout(120);
        const middle = digits(await tileValue(page, "Listens"));
        await page.waitForTimeout(600);
        const end = digits(await tileValue(page, "Listens"));

        assert.ok(
          middle > 0 && middle < end,
          `the number tweens to ${end} (was ${start}, then ${middle})`,
        );

        const motion = await page.evaluate(() => (window as any).__motion);

        const retarget = motion.find(
          (entry: any) =>
            entry.className.includes("bar") &&
            entry.keyframes.some(
              (frame: any) =>
                typeof frame.transform === "string" &&
                frame.transform.startsWith("scaleY("),
            ),
        );

        assert.ok(retarget !== undefined, "the bars retarget with scaleY");
      },
    },
    {
      name: "the busiest bar pulses once and the progress bar fills linearly",
      run: async (page: any) => {
        await page.getByRole("radio", { name: "30 days" }).click();
        await page.waitForTimeout(400);

        const motion = await page.evaluate(() => (window as any).__motion);

        const pulse = motion.find(
          (entry: any) =>
            entry.className.includes("bar") &&
            entry.keyframes.some(
              (frame: any) => typeof frame.opacity === "number",
            ),
        );

        assert.ok(pulse !== undefined, "a new busiest bar pulses once");

        const progress = motion.find(
          (entry: any) => entry.slot === "progress-indicator",
        );

        assert.ok(progress !== undefined, "the playback bar advances");
        assert.equal(progress.duration, 1000, "one push per second");
        assert.equal(progress.easing, "linear", "at a constant speed");
        assert.ok(
          progress.keyframes.every(
            (frame: any) =>
              Object.keys(frame).every((key) => ["offset", "computedOffset", "easing", "composite"].includes(key)) ||
              typeof frame.transform === "string",
          ),
          "the fill is a scaleX, not a width",
        );
      },
    },
    {
      name: "a page change is a view transition with no second entrance",
      run: async (page: any) => {
        await page.evaluate(() => {
          const w = window as any;
          const original = document.startViewTransition.bind(document);

          w.__vt = 0;
          document.startViewTransition = (callback: any) => {
            w.__vt += 1;

            return original(callback);
          };
        });

        // The phone reaches Top music through the tab bar, whose label is
        // shorter than the desktop tab's.
        const tab = (page.viewportSize()?.width ?? 1440) < 768 ? "Top" : "Top music";

        await page.getByRole("link", { name: tab, exact: true }).first().click();
        await page.getByRole("heading", { name: "Top music" }).waitFor();

        const result = await page.evaluate(() => ({
          transitions: (window as any).__vt,
          names: [...document.querySelectorAll("main > *")]
            .slice(0, 2)
            .map((section) => getComputedStyle(section).animationName),
        }));

        assert.equal(result.transitions, 1, "the navigation runs one transition");
        assert.ok(
          result.names.every((name: string) => name === "none"),
          `the incoming page does not also fade in (${result.names.join(", ")})`,
        );
      },
    },
    {
      name: "only an interactive card lifts, and a button transitions its colours",
      run: async (page: any) => {
        if ((page.viewportSize()?.width ?? 0) < 1000) return;

        await page.goto("/overview");
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(900);

        // A KPI tile is a picture of a number, not a control: it must not
        // promise a press it cannot take.
        const tile = page.locator("main section").filter({ hasText: "Listens" }).first();
        const box = await tile.boundingBox();

        await page.mouse.move(
          (box?.x ?? 0) + (box?.width ?? 0) / 2,
          (box?.y ?? 0) + (box?.height ?? 0) / 2,
        );
        await page.waitForTimeout(250);

        const staticTile = await page.evaluate(() => {
          const card = [...document.querySelectorAll("main section")].find(
            (section) => section.querySelector("h2")?.textContent === "Listens",
          );

          return card === undefined
            ? null
            : {
                translate: getComputedStyle(card).translate,
                scale: getComputedStyle(card).scale,
              };
        });

        assert.notEqual(staticTile, null);
        assert.equal(staticTile.translate, "none", "a static tile does not lift");
        assert.equal(staticTile.scale, "none", "a static tile is not scaled");

        // A button's colour fade and its press scale share one transition
        // list; the unlayered `.press` rule must not replace it.
        const button = await page
          .getByRole("link", { name: /Rewind/ })
          .first()
          .evaluate((element: Element) => {
            const style = getComputedStyle(element);

            return {
              property: style.transitionProperty,
              duration: style.transitionDuration,
            };
          });

        for (const property of [
          "background-color",
          "border-color",
          "color",
          "opacity",
          "scale",
        ]) {
          assert.ok(
            button.property.includes(property),
            `a button transitions ${property} (${button.property})`,
          );
        }
        assert.ok(
          /0\.1s|100ms/.test(button.duration),
          `the press keeps its own duration (${button.duration})`,
        );

        // The gallery demonstrates the interactive card the app uses for a
        // panel that acts like a link.
        await page.goto("/__ui");
        await page.getByRole("heading", { name: "Design system" }).waitFor();
        // `hasText` matches the outer Cards section too; the card itself is
        // the innermost match.
        const interactive = page
          .locator("main section")
          .filter({ hasText: "A card that acts like a link" })
          .last();

        await interactive.evaluate((element: Element) => {
          element.scrollIntoView({ block: "center" });
        });
        await page.waitForTimeout(150);
        const interactiveBox = await interactive.boundingBox();

        await page.mouse.move(
          (interactiveBox?.x ?? 0) + (interactiveBox?.width ?? 0) / 2,
          (interactiveBox?.y ?? 0) + (interactiveBox?.height ?? 0) / 2,
        );
        await page.waitForTimeout(250);

        const lifted = await interactive.evaluate((element: Element) => {
          const style = getComputedStyle(element);

          return {
            translate: style.translate,
            scale: style.scale,
            transition: style.transitionProperty,
          };
        });

        assert.match(lifted.translate, /0px -2px/, "an interactive card lifts 2px");
        assert.equal(lifted.scale, "none", "a resting card is not scaled");
        assert.ok(
          /translate/.test(lifted.transition) && /box-shadow/.test(lifted.transition),
          `a lift transitions its translate and shadow (${lifted.transition})`,
        );
        assert.ok(
          !/width|height|top|left/.test(lifted.transition),
          `a lift is not a layout transition (${lifted.transition})`,
        );

        await page.mouse.move(0, 0);

        // The footer lives on the signed-out side of the site, so this check
        // borrows a visitor's session and hands the account back afterwards.
        await page.context().clearCookies();
        await page.goto("/overview");
        await page.locator("footer a", { hasText: "Privacy" }).first().hover();
        // The hover scrolls the footer into view; the pointer only lands on
        // the link once that settles.
        await page.waitForTimeout(300);

        const underline = await page.evaluate(() => {
          const link = [...document.querySelectorAll("footer a")].find(
            (anchor) => anchor.textContent?.trim() === "Privacy",
          );

          return link === undefined
            ? null
            : getComputedStyle(link, "::after").transform;
        });

        assert.match(underline, /matrix\(1, 0, 0, 1, 0, 0\)/, "the underline slides in");

        await signIn(page);
      },
    },
    {
      name: "reduced motion keeps the result and drops the movement",
      run: async (page: any) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        // Read the entrance before the layout clears the first-load marker,
        // which happens 700ms after hydration.
        await page.goto("/", { waitUntil: "domcontentloaded" });

        const entrance = await page.evaluate(() => ({
          names: [...document.querySelectorAll("main > *")]
            .slice(0, 2)
            .map((section) => getComputedStyle(section).animationName),
        }));

        assert.deepEqual(
          entrance.names,
          ["fade", "fade"],
          `a reduced-motion page load fades rather than sliding (${entrance.names.join(", ")})`,
        );

        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(900);

        await recordAnimations(page);
        await page.getByRole("radio", { name: "6 months" }).click();
        await page.waitForTimeout(400);

        const result = await page.evaluate(() => ({
          motion: (window as any).__motion.length,
          names: [...document.querySelectorAll("main > *")]
            .slice(0, 2)
            .map((section) => getComputedStyle(section).animationName),
          running: document.getAnimations().filter(
            (animation) =>
              animation.playState === "running" &&
              (animation as any).animationName !== undefined,
          ).length,
        }));

        assert.equal(result.motion, 0, "no scripted motion runs");
        assert.equal(result.running, 0, "no CSS animation runs");

        // The number is final at once rather than counting up.
        const value = await tileValue(page, "Listens");
        await page.waitForTimeout(50);
        assert.equal(await tileValue(page, "Listens"), value);

        await page.emulateMedia({ reducedMotion: null });
      },
    },
    {
      name: "320px at 200% text keeps every page inside the screen",
      run: async (page: any) => {
        await page.emulateMedia({ reducedMotion: null });
        await page.setViewportSize({ width: 320, height: 720 });
        await setFontScale(page, 200);
        await page.goto("/overview");
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(600);

        await assertNoHorizontalOverflow(page, "overview 320 at 200%");

        const tiles = await page.evaluate(() => {
          const cards = [...document.querySelectorAll("main section")].filter((section) =>
            ["Listens", "Listening time", "Artists", "Streak"].includes(
              section.querySelector("h2")?.textContent ?? "",
            ),
          );

          return cards.slice(0, 2).map((card) =>
            Math.round(card.getBoundingClientRect().left),
          );
        });

        assert.equal(tiles[0], tiles[1], "the tiles stack one per row");

        await page.goto("/settings");
        await page.getByRole("heading", { name: "Settings" }).waitFor();
        await assertNoHorizontalOverflow(page, "settings 320 at 200%");

        // Left at 320 / 200% on purpose: the screenshot after this step is the
        // zoomed state, and the next step resets the viewport itself.
      },
    },
    {
      name: "a tablet keeps the tiles two per row and the desktop four",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1024, height: 800 });
        await setFontScale(page, 100);
        await page.goto("/overview");
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(900);

        /** How many tiles share the first row. */
        const perRow = () =>
          page.evaluate(() => {
            const cards = [...document.querySelectorAll("main section")].filter(
              (section) =>
                ["Listens", "Listening time", "Artists", "Streak"].includes(
                  section.querySelector("h2")?.textContent ?? "",
                ),
            );
            const tops = cards.map((card) =>
              Math.round(card.getBoundingClientRect().top),
            );
            const first = tops[0];

            return {
              count: cards.length,
              firstRow: tops.filter((top) => top === first).length,
            };
          });

        const tablet = await perRow();
        assert.equal(tablet.count, 4, "all four tiles render");
        assert.equal(tablet.firstRow, 2, "a tablet keeps the design's 2x2 grid");
        await assertNoHorizontalOverflow(page, "overview 1024");

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(300);
        const desktop = await perRow();
        assert.equal(desktop.firstRow, 4, "desktop shows four across");
      },
    },
    {
      name: "the range control works from the keyboard alone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await setFontScale(page, 100);
        await page.goto("/overview");
        await page.getByRole("region", { name: "Now playing" }).waitFor();

        // Focus the checked range item directly, as a screen reader's form
        // navigation would, then move with the arrow key the group supports.
        await page.getByRole("radio", { name: "30 days" }).focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(
          () =>
            document.querySelector("main h1")?.textContent?.includes("over six months") ===
            true,
          undefined,
          { timeout: 5_000 },
        );

        const focused = await page.evaluate(() => {
          const style = getComputedStyle(document.activeElement as Element);

          return {
            name: document.activeElement?.getAttribute("aria-checked"),
            outline: style.outlineWidth,
          };
        });

        assert.equal(focused.name, "true", "focus moves with the selection");
        assert.equal(focused.outline, "2px", "the focus ring is the cobalt one");
      },
    },
    {
      name: "a phone range control is a 40px target that reveals its checked range",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await setFontScale(page, 100);
        await page.goto("/overview");
        await page.getByRole("region", { name: "Now playing" }).waitFor();
        await page.waitForTimeout(600);

        const before = await page.evaluate(() => {
          const control = document.querySelector(
            'main [data-slot="segmented-control"]',
          );
          const item = control?.querySelector(
            '[data-slot="segmented-control-item"]',
          );

          return control === null || item === null || item === undefined
            ? null
            : {
                height: Math.round(item.getBoundingClientRect().height),
                overflow: control.hasAttribute("data-overflow"),
                scroll: control.scrollWidth,
                client: control.clientWidth,
              };
        });

        assert.notEqual(before, null);
        assert.equal(before.height, 40, "a phone item is a full touch target");
        assert.equal(
          before.overflow,
          before.scroll > before.client,
          "the edge fade matches the strip's actual overflow",
        );
        // The phone keeps Custom out of the six-item row and opens it from
        // this button instead.
        await page.getByRole("button", { name: "Choose dates" }).waitFor();

        // A 320px phone genuinely overflows, so choosing the last range has
        // to bring it into view rather than leaving it past the edge.
        await page.setViewportSize({ width: 320, height: 844 });
        await page.waitForTimeout(300);

        const narrow = await page.evaluate(() => {
          const control = document.querySelector(
            'main [data-slot="segmented-control"]',
          ) as HTMLElement | null;

          return control === null
            ? null
            : {
                overflow: control.hasAttribute("data-overflow"),
                scroll: control.scrollWidth,
                client: control.clientWidth,
              };
        });

        assert.notEqual(narrow, null);
        assert.ok(
          narrow.scroll > narrow.client,
          `the ranges are wider than a 320px phone (${narrow.scroll} > ${narrow.client})`,
        );
        assert.equal(narrow.overflow, true, "the strip advertises its overflow");

        await page.getByRole("radio", { name: "All time" }).click();
        await page.waitForTimeout(500);

        const after = await page.evaluate(() => {
          const control = document.querySelector(
            'main [data-slot="segmented-control"]',
          ) as HTMLElement | null;
          const checked = control?.querySelector("[data-checked]");
          const controlBox = control?.getBoundingClientRect();
          const checkedBox = checked?.getBoundingClientRect();

          return control === null ||
            controlBox === undefined ||
            checkedBox === undefined ||
            checked === null ||
            checked === undefined
            ? null
            : {
                label: checked.textContent?.trim(),
                scrollLeft: control.scrollLeft,
                left: checkedBox.left - controlBox.left,
                right: controlBox.right - checkedBox.right,
              };
        });

        assert.notEqual(after, null);
        assert.equal(after.label, "All time", "the chosen range is checked");
        assert.ok(after.scrollLeft > 0, "the strip scrolls the chosen range into view");
        assert.ok(
          after.left >= -1 && after.right >= -1,
          `the chosen range is scrolled into view (left ${after.left}, right ${after.right})`,
        );
      },
    },
  ],
};
