import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
  topTrack,
} from "./fixtures.ts";

const warnings: string[] = [];

/** Elements whose text is wider than the box that clips it. */
async function clippedText(page: any, label: string) {
  const clipped = await page.evaluate(() => {
    const found: Array<Record<string, unknown>> = [];

    for (const element of document.querySelectorAll(
      "h1,h2,h3,h4,p,span,a,button,label,dt,dd,li,strong",
    )) {
      const style = getComputedStyle(element);

      if (style.display === "inline") continue;
      if (element.clientWidth === 0 || element.clientHeight === 0) continue;
      if (style.textOverflow === "ellipsis") continue;
      if (element.scrollWidth <= element.clientWidth + 2) continue;
      // A row whose inner text is deliberately ellipsised is not clipped text.
      if (
        [...element.querySelectorAll("*")].some(
          (child) => getComputedStyle(child).textOverflow === "ellipsis",
        )
      ) {
        continue;
      }

      found.push({
        tag: element.tagName,
        text: (element.textContent ?? "").trim().slice(0, 50),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        overflow: style.overflowX,
      });
    }

    return found;
  });

  assert.deepEqual(clipped, [], `${label}: clipped text ${JSON.stringify(clipped)}`);
}

/** Controls or boxes reaching past the viewport without a scroller. */
async function clippedBoxes(page: any, label: string) {
  const outside = await page.evaluate(() => {
    const found: Array<Record<string, unknown>> = [];

    const inScroller = (element: Element) => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);

        if (style.overflowX === "auto" || style.overflowX === "scroll") return true;
      }

      return false;
    };

    for (const element of document.querySelectorAll("button,a,input,select,img,h1,h2")) {
      const rect = element.getBoundingClientRect();

      if (rect.width === 0 || rect.height === 0) continue;
      if (inScroller(element)) continue;
      if (rect.right <= window.innerWidth + 1 && rect.left >= -1) continue;

      found.push({
        tag: element.tagName,
        text: (element.textContent ?? "").trim().slice(0, 40),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      });
    }

    return found;
  });

  assert.deepEqual(outside, [], `${label}: boxes past the viewport ${JSON.stringify(outside)}`);
}

const check = async (page: any, label: string) => {
  await assertNoHorizontalOverflow(page, label);
  await clippedText(page, label);
  await clippedBoxes(page, label);
};

export default {
  title: "QA: responsive, large text, focus and reduced motion",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "setup traces console warnings and page errors",
      run: async (page: any) => {
        page.on("console", (message: any) => {
          if (message.type() === "warning") warnings.push(message.text().slice(0, 160));
        });
        page.on("pageerror", (error: any) => warnings.push(`pageerror: ${error.message}`));
        await signIn(page);
        await stubSpotify(page);
        await stubAccount(page);
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
      },
    },
    {
      name: "desktop keeps the header controls on one line with focus rings",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await check(page, "profile 1440");
        await page.getByRole("link", { name: /Profile/ }).focus();
        const focused = await page.evaluate(() => ({
          text: document.activeElement?.textContent?.trim().slice(0, 30),
          outline: getComputedStyle(document.activeElement as Element).outlineWidth,
        }));
        assert.match(focused.text ?? "", /Profile/);
        assert.notEqual(focused.outline, "0px");
      },
    },
    {
      name: "390px profile keeps the mobile header scrollable, not broken",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await check(page, "profile 390");
        const scrollbar = await page.evaluate(() => {
          const nav = document.querySelector("header nav");

          return nav ? getComputedStyle(nav).scrollbarWidth : null;
        });
        assert.equal(scrollbar, "none");
      },
    },
    {
      name: "320px at 200% text keeps every page readable",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        for (const [path, ready] of [
          ["/", async () => page.getByRole("heading", { name: "Demo listener" }).waitFor()],
          ["/favourites/tracks", async () => page.getByRole("heading", { name: "Top Tracks" }).waitFor()],
          ["/export", async () => page.getByRole("checkbox").first().waitFor()],
          ["/account", async () => page.getByRole("heading", { name: "Enabled" }).waitFor()],
          ["/discover", async () => page.getByRole("button", { name: "Generate selection" }).waitFor()],
        ] as const) {
          await page.goto(path);
          await ready();
          await setFontScale(page, 200);
          await check(page, `${path} 320 200%`);
          await setFontScale(page, 100);
        }
      },
    },
    {
      name: "a signed-in unknown URL still shows the 404 inside the app",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/no-such-route");
        await page.getByRole("heading", { name: "NOT FOUND" }).waitFor();
        assert.equal(await page.getByRole("link", { name: /Favourites/ }).isVisible(), true);
      },
    },
    {
      name: "reduced motion removes transitions and card animations",
      run: async (page: any) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        const styles = await page.evaluate(() => {
          const fade = document.querySelector(".content-fade-in");

          return {
            animation: fade ? getComputedStyle(fade).animationDuration : null,
            transition: getComputedStyle(document.querySelector("a") as Element).transitionDuration,
          };
        });
        assert.ok(["0.01ms", "1e-05s"].includes(styles.animation ?? ""), `animation: ${styles.animation}`);
        assert.ok(["0.01ms", "1e-05s"].includes(styles.transition ?? ""), `transition: ${styles.transition}`);
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
    {
      name: "a broken cover falls back to the local placeholder",
      run: async (page: any) => {
        await stubSpotify(page, {
          topTracks: (offset: number) => ({
            items: [{ ...topTrack(offset + 1), album: { images: [{ url: "https://images.example.invalid/broken.png" }] } }],
            next: null,
            total: 1,
            limit: 50,
            offset,
          }),
        });
        await page.goto("/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        await page.waitForFunction(() => {
          const image = document.querySelector("main img");
          return image instanceof HTMLImageElement && image.src.endsWith("/assets/placeholder.svg");
        });
      },
    },
    {
      name: "only known Solid dev diagnostics were logged",
      note: "Solid 2 flags the profile's designed catch-and-fallback reads and the favourites paging relay in development. No other warning or uncaught error appeared.",
      run: async () => {
        const unexpected = warnings.filter(
          (warning) =>
            !warning.startsWith("[CAUGHT_REACTIVE_READ]") &&
            !warning.startsWith("[EFFECT_RELAY_TEAR]"),
        );
        assert.deepEqual(unexpected, []);
      },
    },
  ],
};
