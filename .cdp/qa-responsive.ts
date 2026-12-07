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
  const { outside, selfTest } = await page.evaluate(() => {
    const inScroller = (element: Element) => {
      // Stop before body: `body { overflow-y: scroll }` makes its computed
      // `overflow-x` `auto`, so walking all the way up would exempt every box.
      for (
        let node = element.parentElement;
        node && node !== document.body && node !== document.documentElement;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);

        // The header nav is deliberately scrollable and hides its scrollbar.
        if (node.classList.contains("no-scrollbar")) return true;
        // Only a container that really scrolls sideways swallows overflow.
        if (style.overflowX === "auto" || style.overflowX === "scroll") {
          if (node.scrollWidth > node.clientWidth + 1) return true;
        }
      }

      return false;
    };

    // An injected over-wide box proves the walk still sees overflow, so this
    // check cannot go inert again without failing.
    const probe = document.createElement("a");
    probe.dataset["clippedBoxesProbe"] = "true";
    probe.style.cssText = "display:block;position:fixed;left:0;top:0;width:5000px;height:16px";
    document.body.append(probe);

    const found: Array<Record<string, unknown>> = [];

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
        probe: element.dataset["clippedBoxesProbe"] === "true",
      });
    }

    probe.remove();

    return {
      outside: found.filter((box) => !box.probe).map((box) => {
        delete box.probe;
        return box;
      }),
      selfTest: found.some((box) => box.probe),
    };
  });

  assert.equal(selfTest, true, `${label}: clipped boxes self-test missed an over-wide element`);
  assert.deepEqual(outside, [], `${label}: boxes past the viewport ${JSON.stringify(outside)}`);
}

const check = async (page: any, label: string) => {
  await assertNoHorizontalOverflow(page, label);
  await clippedText(page, label);
  await clippedBoxes(page, label);
};

const openMenu = async (page: any) => {
  await page.locator("header details > summary").click();
  await page.waitForFunction(() => document.querySelector("header details")?.open === true);
};

const menuOpen = (page: any) =>
  page.evaluate(() => document.querySelector("header details")?.open === true);

/** The disclosure holds every destination plus Logout. */
const assertMenuLinks = async (page: any, label: string) => {
  for (const name of ["Profile", "Favourites", "Export Data", "Account", "Discover"]) {
    assert.equal(
      await page.getByRole("link", { name: new RegExp(name) }).isVisible(),
      true,
      `${label}: ${name} link visible`,
    );
  }

  assert.equal(
    await page.getByRole("button", { name: "Logout" }).isVisible(),
    true,
    `${label}: Logout visible`,
  );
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
      name: "1280px keeps the desktop header unchanged and hides the Menu",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await check(page, "profile 1280");
        assert.equal(await page.locator("header details").isVisible(), false);
        assert.equal(await page.getByRole("link", { name: /Profile/ }).isVisible(), true);
        assert.equal(await page.getByRole("button", { name: "Logout" }).isVisible(), true);
        const links = await page.evaluate(() =>
          [...document.querySelectorAll("header nav a")]
            .filter((link) => link.getClientRects().length > 0)
            .map((link) => (link.textContent ?? "").trim().split(" ")[0]),
        );
        assert.deepEqual(links, ["Profile", "Favourites", "Export", "Account", "Discover"]);
      },
    },
    {
      name: "390px at 200% text opens a Menu with every link and Logout",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await setFontScale(page, 200);
        assert.equal(await page.locator("header > nav").isVisible(), false);
        await openMenu(page);
        await assertMenuLinks(page, "390 200%");
        await assertNoHorizontalOverflow(page, "menu 390 200%");

        // A link to the page already open still closes the menu.
        await page.getByRole("link", { name: /Profile/ }).click();
        assert.equal(await menuOpen(page), false, "menu closed after clicking the current page");

        await openMenu(page);
        await page.getByRole("link", { name: /Favourites/ }).click();
        await page.waitForURL((url: URL) => url.pathname === "/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        assert.equal(await menuOpen(page), false, "menu closed after navigating");
        await assertNoHorizontalOverflow(page, "favourites 390 200%");
        await setFontScale(page, 100);
      },
    },
    {
      name: "320px at 200% text opens a Menu with every link and Logout",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await setFontScale(page, 200);
        await openMenu(page);
        await assertMenuLinks(page, "320 200%");
        await check(page, "menu 320 200%");

        await page.getByRole("link", { name: /Favourites/ }).click();
        await page.waitForURL((url: URL) => url.pathname === "/favourites/tracks");
        await page.getByRole("heading", { name: "Top Tracks" }).waitFor();
        assert.equal(await menuOpen(page), false, "menu closed after navigating");
        await check(page, "favourites 320 200%");
        await setFontScale(page, 100);
      },
    },
    {
      name: "390px at 200% text shows every destination in the open Menu",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await setFontScale(page, 200);
        await openMenu(page);
        await assertMenuLinks(page, "390 open menu");
        await assertNoHorizontalOverflow(page, "390 open menu");
      },
    },
    {
      name: "320px at 200% text shows every destination in the open Menu",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();
        await setFontScale(page, 200);
        await openMenu(page);
        await assertMenuLinks(page, "320 open menu");
        await assertNoHorizontalOverflow(page, "320 open menu");
      },
    },
    {
      name: "the Menu summary toggles from the keyboard and Alt shortcuts still work",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/");
        await page.getByRole("heading", { name: "Demo listener" }).waitFor();

        const summary = page.locator("header details > summary");
        await summary.focus();
        assert.equal(
          await page.evaluate(() => document.activeElement?.tagName),
          "SUMMARY",
          "summary takes focus",
        );

        await page.keyboard.press("Enter");
        assert.equal(await menuOpen(page), true, "Enter opens the menu");
        await page.keyboard.press("Space");
        assert.equal(await menuOpen(page), false, "Space closes the menu");
        await page.keyboard.press("Enter");
        assert.equal(await menuOpen(page), true, "Enter reopens the menu");
        await page.keyboard.press("Escape");
        assert.equal(await menuOpen(page), false, "Escape closes the menu");

        // Leave the menu open: the first shortcut should still navigate and
        // the route effect should close it.
        await page.keyboard.press("Enter");
        assert.equal(await menuOpen(page), true, "Enter leaves the menu open for the shortcut");

        for (const [key, path] of [
          ["2", "/favourites/tracks"],
          ["3", "/export"],
          ["4", "/account"],
          ["5", "/discover"],
          ["1", "/"],
        ] as const) {
          await page.keyboard.press(`Alt+${key}`);
          await page.waitForURL((url: URL) => url.pathname === path);
          assert.equal(await menuOpen(page), false, `menu closed after Alt+${key}`);
        }
      },
    },
    {
      name: "320px and 390px at 200% text keep every page readable",
      run: async (page: any) => {
        for (const [width, height] of [
          [320, 800],
          [390, 844],
        ] as const) {
          await page.setViewportSize({ width, height });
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
            await check(page, `${path} ${width} 200%`);
            await setFontScale(page, 100);
          }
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
