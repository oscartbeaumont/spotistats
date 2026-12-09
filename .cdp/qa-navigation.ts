import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  demoDisplayName,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/** Console warnings and errors the run produced, for the final check. */
const diagnostics: string[] = [];

/** The view-transition types the router recorded, newest last. */
const recordTransitions = (page: any) =>
  page.evaluate(() => {
    const target = window as unknown as {
      __transitions?: string[][];
      __restoreViewTransition?: () => void;
    };
    const original = document.startViewTransition?.bind(document);

    target.__transitions = [];
    target.__restoreViewTransition = () => {
      if (original) document.startViewTransition = original;
    };

    if (!original) return;

    document.startViewTransition = ((update: any) => {
      target.__transitions?.push([document.documentElement.dataset.vt ?? ""]);
      return original(update);
    }) as typeof document.startViewTransition;
  });

const transitions = (page: any): Promise<string[][]> =>
  page.evaluate(() => (window as unknown as { __transitions?: string[][] }).__transitions ?? []);

export default {
  title: "QA: app shell, routing and navigation transitions",
  baseUrl: "http://127.0.0.1:5327",
  steps: [
    {
      name: "signs in through the development session",
      run: async (page: any) => {
        page.on("console", (message: any) => {
          // The deliberate 404 navigation logs the document's own failed
          // request; its status is asserted above.
          if (message.text().includes("Failed to load resource")) return;

          if (message.type() === "warning" || message.type() === "error") {
            diagnostics.push(message.text().slice(0, 240));
          }
        });
        page.on("pageerror", (error: any) =>
          diagnostics.push(`pageerror: ${String(error.message).slice(0, 200)}`),
        );
        await signIn(page);
        // The signed-in overview leads with the generated sentence and names
        // the account in the avatar menu; there is no greeting heading.
        await page.locator("main h1").waitFor();
        await page
          .getByRole("button", { name: `Account menu for ${demoDisplayName}` })
          .waitFor();
      },
    },
    {
      name: "the signed-in overview is server-rendered at /overview",
      note: "The raw HTML names the account, while the site root stays the landing page for everyone.",
      run: async (page: any) => {
        const html = await page.evaluate(() =>
          fetch("/overview").then((response) => response.text()),
        );

        assert.match(html, new RegExp(demoDisplayName), "the shell is in the HTML");
        assert.match(html, /ss-session/, "the session snapshot is embedded");

        const landing = await page.evaluate(() =>
          fetch("/").then((response) => response.text()),
        );

        assert.match(
          landing,
          /Keep a full history of your listening/i,
          "the site root stays the landing page when signed in",
        );
      },
    },
    {
      name: "the jobs badge reads a small list only for the Library",
      note: "The badge is a hint; every other navigation must not spend a jobs read on it.",
      run: async (page: any) => {
        const requests: string[] = [];

        page.on("request", (request: any) => {
          const url = new URL(request.url());

          if (
            request.method() === "GET" &&
            (url.pathname === "/api/jobs" || url.pathname === "/api/jobs/")
          ) {
            requests.push(url.search);
          }
        });

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();
        await page.waitForTimeout(400);

        assert.equal(requests.length, 1, "the overview mount reads the badge once");
        assert.equal(new URLSearchParams(requests[0]).get("limit"), "10");

        await page.getByRole("link", { name: "Top music", exact: true }).click();
        await page.waitForURL((url: URL) => url.pathname === "/top/tracks");
        await page.waitForTimeout(400);
        assert.equal(requests.length, 1, "a non-Library navigation stays quiet");

        await page.getByRole("link", { name: "Library", exact: true }).click();
        await page.waitForURL((url: URL) => url.pathname === "/library");

        // The page's mount runs after the navigation transition commits, so
        // poll for its request rather than assuming a fixed frame count.
        const deadline = Date.now() + 3_000;

        while (requests.length < 2 && Date.now() < deadline) {
          await page.waitForTimeout(100);
        }

        assert.equal(requests.length, 2, "arriving in the Library refreshes it");
      },
    },
    {
      name: "desktop tabs navigate and animate the page change",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();
        await recordTransitions(page);

        const chrome = page.locator("header.app-chrome-desktop");
        await chrome.waitFor();
        assert.equal(await page.locator("nav.app-tabbar").isVisible(), false);
        assert.deepEqual(
          await chrome.locator("nav a").allTextContents(),
          ["Overview", "Top music", "Library", "Settings"],
          "the desktop nav ends with Settings",
        );

        await page.getByRole("link", { name: "Top music", exact: true }).click();
        await page.waitForURL((url: URL) => url.pathname === "/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();

        assert.deepEqual(await transitions(page), [["page-forward"]]);
        await page.evaluate(() => (window as unknown as { __restoreViewTransition?: () => void }).__restoreViewTransition?.());

        // The chrome is still the same element, and the tab is marked current.
        await chrome.waitFor();
        assert.equal(
          await page.getByRole("link", { name: "Top music", exact: true }).getAttribute("aria-current"),
          "page",
        );
        // The active-tab pill is the named shared element on desktop, the tabs
        // are not underlined, and the content starts at the 32px page margin.
        const layout = await page.evaluate(() => {
          const header = document.querySelector(
            "header.app-chrome-desktop",
          ) as HTMLElement | null;
          const active = header?.querySelector(
            'nav a[aria-current="page"]',
          ) as HTMLElement | null;
          const pill = active?.querySelector(
            ".nav-pill-desktop",
          ) as HTMLElement | null;
          const logo = header?.querySelector(
            'a[aria-label="Spotistats home"]',
          ) as HTMLElement | null;
          const heading = document.querySelector("main h1") as HTMLElement | null;

          return {
            pill: pill ? getComputedStyle(pill).viewTransitionName : null,
            tabDecoration: active ? getComputedStyle(active).textDecorationLine : null,
            logoLeft: logo ? Math.round(logo.getBoundingClientRect().left) : null,
            headingLeft: heading
              ? Math.round(heading.getBoundingClientRect().left)
              : null,
          };
        });

        assert.equal(layout.pill, "nav-pill", "the desktop pill is the shared element");
        assert.equal(layout.tabDecoration, "none", "nav tabs are not underlined");
        assert.equal(layout.logoLeft, 32, "the wordmark starts at the page margin");
        assert.equal(layout.headingLeft, 32, "page content starts at the page margin");

        await assertNoHorizontalOverflow(page, "top 1440");
      },
    },
    {
      name: "a page transition holds the old page until the route loads",
      note:
        "The Library chunk is delayed, so the transition is still pending after the click. The old page stays on screen instead of a skeleton or paper frame.",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });

        // A document load drops the route chunks, so the delay is real.
        await page.goto("/overview");
        await page.locator("main h1").waitFor();

        await page.route("**/src/pages/Library.tsx*", async (route: any) => {
          await new Promise((resolve) => setTimeout(resolve, 900));
          await route.continue();
        });

        await page.evaluate(() => {
          const w = window as unknown as { __routeProbe?: any[] };
          const original = document.startViewTransition.bind(document);

          w.__routeProbe = [];
          document.startViewTransition = ((callback: any) => {
            const record: any = {};

            w.__routeProbe?.push(record);

            return original(async () => {
              try {
                await callback();
              } finally {
                record.heading =
                  document.querySelector("main h1")?.textContent ?? null;
                record.nav = [
                  ...document.querySelectorAll(
                    "header.app-chrome-desktop nav a",
                  ),
                ].map((anchor) => anchor.textContent?.trim());
              }
            });
          }) as typeof document.startViewTransition;
        });

        await page.getByRole("link", { name: "Library", exact: true }).click();
        await page.waitForTimeout(250);

        assert.equal(
          await page.evaluate(() => {
            const record = (window as unknown as { __routeProbe?: any[] })
              .__routeProbe?.[0];

            return record !== undefined && record.heading === undefined;
          }),
          true,
          "the transition still holds the old page while the route loads",
        );
      },
    },
    {
      name: "the transition captures the routed page, never the skeleton",
      run: async (page: any) => {
        await page.getByRole("heading", { name: /^Library$/ }).first().waitFor();

        const probe = await page.evaluate(
          () =>
            (window as unknown as { __routeProbe?: any[] }).__routeProbe?.[0] ??
            null,
        );

        assert.equal(
          probe?.heading,
          "Library",
          "the incoming snapshot is the page, not the skeleton",
        );
        assert.deepEqual(
          probe?.nav,
          ["Overview", "Top music", "Library", "Settings"],
          "the nav labels are intact for the whole transition",
        );

        await page.unroute("**/src/pages/Library.tsx*");
      },
    },
    {
      name: "a reduced-motion navigation updates without a transition",
      run: async (page: any) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();
        await recordTransitions(page);

        await page.getByRole("link", { name: "Library", exact: true }).click();
        await page.waitForURL((url: URL) => url.pathname === "/library");
        await page.getByRole("heading", { name: /^Library$/ }).waitFor();

        assert.deepEqual(await transitions(page), []);
        await page.evaluate(() => (window as unknown as { __restoreViewTransition?: () => void }).__restoreViewTransition?.());
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
    {
      name: "the avatar menu offers Settings and Sign out",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/overview");
        await page.getByRole("button", { name: new RegExp(`Account menu for ${demoDisplayName}`) }).click();
        await page.getByRole("menuitem", { name: "Settings" }).waitFor();
        await page.getByRole("menuitem", { name: "Sign out" }).waitFor();
        await page.getByRole("menuitem", { name: "Settings" }).click();
        await page.waitForURL((url: URL) => url.pathname === "/settings");
        await page.getByRole("heading", { name: /^Settings$/ }).waitFor();
      },
    },
    {
      name: "a signed-in unknown URL keeps the app shell",
      run: async (page: any) => {
        const response = await page.goto("/no-such-route");
        assert.equal(response?.status(), 404);
        await page.getByRole("heading", { name: /left no trace/ }).waitFor();
        await page.locator("header.app-chrome-desktop").waitFor();
        await page.locator("nav.app-tabbar").waitFor({ state: "attached" });
        assert.equal(await page.locator("nav.app-tabbar").isVisible(), false);
      },
    },
    {
      name: "mobile shows the tab bar and no desktop tab row",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();
        await page.waitForTimeout(100);

        assert.equal(await page.locator("header.app-chrome-desktop").isVisible(), false);
        assert.equal(await page.locator("header.app-chrome-mobile").isVisible(), true);

        const tabs = page.locator("nav.app-tabbar a");
        assert.equal(await tabs.count(), 4);
        assert.deepEqual(await tabs.allTextContents(), ["Overview", "Top", "Library", "Settings"]);
        assert.equal(await page.locator("nav.app-tabbar a[aria-current=page]").innerText(), "Overview");
        await assertNoHorizontalOverflow(page, "overview 390");
      },
    },
    {
      name: "mobile navigation switches tabs and keeps the bar",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();
        await recordTransitions(page);

        await page.locator("nav.app-tabbar").getByRole("link", { name: "Library" }).click();
        await page.waitForURL((url: URL) => url.pathname === "/library");
        await page.getByRole("heading", { name: /^Library$/ }).waitFor();

        assert.deepEqual(await transitions(page), [["page-forward"]]);
        await page.evaluate(() => (window as unknown as { __restoreViewTransition?: () => void }).__restoreViewTransition?.());
        assert.equal(
          await page.locator("nav.app-tabbar a[aria-current=page]").innerText(),
          "Library",
        );
        await assertNoHorizontalOverflow(page, "library 390");
      },
    },
    {
      name: "mobile works at 320px and 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        for (const [path, heading] of [
          // The overview's heading is the generated sentence, which depends on
          // whether the throwaway account has any plays yet.
          [
            "/",
            /Keep a full history|Turn on history|listening history starts here|hours of music|plays /,
          ],
          ["/top/tracks", /^Top music$/],
          ["/library", /^Library$/],
          ["/settings", /^Settings$/],
        ] as const) {
          await page.goto(path);
          await page.getByRole("heading", { name: heading }).first().waitFor();
          await setFontScale(page, 200);
          await assertNoHorizontalOverflow(page, `${path} 320 200%`);
          await setFontScale(page, 100);
        }
      },
    },
    {
      name: "keyboard-only navigation reaches the tabs",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/overview");
        await page.locator("main h1").waitFor();

        const overview = page.getByRole("link", { name: "Overview", exact: true });
        await overview.focus();
        const outline = await page.evaluate(
          () => getComputedStyle(document.activeElement as Element).outlineWidth,
        );
        assert.notEqual(outline, "0px", "the focused tab keeps its ring");

        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await page.waitForURL((url: URL) => url.pathname === "/top/tracks");
        await page.getByRole("heading", { name: "Top music" }).waitFor();
      },
    },
    {
      name: "a failed sign-out keeps the session and says so",
      note: "If the worker cannot clear the HttpOnly cookie, the UI must not pretend it did: the next visit would still be signed in.",
      run: async (page: any) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await signIn(page);
        await page.locator("main h1").waitFor();

        await page.route("**/api/session/logout", (route: any) =>
          route.fulfill({ status: 500, json: { error: "boom" } }),
        );

        await page.getByRole("button", { name: /Account menu/ }).first().click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await page.getByText(/Couldn't sign you out/).waitFor();
        await page.locator("main h1").waitFor();
        await page.locator("header.app-chrome-desktop").waitFor();

        await page.unroute("**/api/session/logout");
        await page.getByRole("button", { name: /Account menu/ }).first().click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await page.waitForURL((url: URL) => url.pathname === "/");
        await page
          .getByRole("heading", { name: /Keep a full history of your listening/ })
          .waitFor();
        assert.equal(
          await page.locator("header.app-chrome-desktop").count(),
          0,
          "the app shell is gone after a successful sign-out",
        );
      },
    },
    {
      name: "only known Solid dev diagnostics were logged",
      note: "A hydration key miss or an untracked reactive read would mean the server and client rendered different pages.",
      run: async () => {
        assert.deepEqual(diagnostics, []);
      },
    },
  ],
};
