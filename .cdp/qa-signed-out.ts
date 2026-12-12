import assert from "node:assert/strict";

import { assertNoHorizontalOverflow, setFontScale } from "./fixtures.ts";

export default {
  title: "QA: signed-out pages, policies and crawler files",
  baseUrl: "http://127.0.0.1:5327",
  steps: [
    {
      name: "landing page server-renders for a signed-out visitor",
      run: async (page: any) => {
        await page.context().clearCookies();
        const response = await page.goto("/");
        assert.equal(response?.status(), 200);
        await page
          .getByRole("heading", { name: /Keep a full history of your listening/i })
          .waitFor();
        await page
          .getByRole("link", { name: /Try (?:without an account|the demo)/ })
          .first()
          .waitFor();
        assert.match(await page.title(), /Spotistats/);
        // The signed-in chrome must not be in the document at all.
        assert.equal(
          await page.getByRole("navigation", { name: "Main" }).count(),
          0,
          "the app shell is absent on the public landing page",
        );
        await assertNoHorizontalOverflow(page, "landing desktop");
      },
    },
    {
      name: "sign-in page lists the enabled services",
      run: async (page: any) => {
        await page.goto("/signin");
        await page.getByRole("heading", { name: /Pick up where your listening/i }).waitFor();
        await page.getByRole("link", { name: /Spotify/ }).first().waitFor();
        assert.equal(new URL(page.url()).pathname, "/signin");

        // The sign-in link must reach the worker, not be taken over by the
        // client router: a client navigation here would never start OAuth.
        await page.route("**/api/auth/**", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "text/html",
            body: '<p id="oauth-reached">OAuth route reached</p>',
          }),
        );
        await page.getByRole("link", { name: /Spotify/ }).first().click();
        await page.waitForURL("**/api/auth/spotify/start**");
        await page.locator("#oauth-reached").waitFor();
        await page.unroute("**/api/auth/**");
      },
    },
    {
      name: "clears the pre-redesign session and explains why",
      note: "The old app kept a Spotify token in localStorage; the rebuild removes it on boot and shows the notice on the sign-in screen.",
      run: async (page: any) => {
        await page.evaluate(() => {
          localStorage.setItem("auth", JSON.stringify({ status: "authenticated" }));
          sessionStorage.clear();
        });
        await page.goto("/");
        await page.waitForFunction(() => localStorage.getItem("auth") === null);

        await page.goto("/signin");
        await page.getByText(/We have rebuilt Spotistats/).waitFor();
        assert.equal(
          await page.evaluate(() => sessionStorage.getItem("ss-relogin-notice")),
          "1",
        );
        await page.evaluate(() => sessionStorage.clear());
      },
    },
    {
      name: "an OAuth error code is explained above the buttons",
      run: async (page: any) => {
        await page.goto("/signin?error=access_denied");
        await page.getByText(/You cancelled the sign-in/i).waitFor();
      },
    },
    {
      name: "privacy policy is public and readable",
      run: async (page: any) => {
        await page.goto("/privacy");
        await page.getByRole("heading", { name: "Privacy policy" }).waitFor();
        assert.match(await page.locator("main").innerText(), /Where your data lives/i);
        assert.equal(new URL(page.url()).pathname, "/privacy");
      },
    },
    {
      name: "terms page exists so the sign-in links do not 404",
      run: async (page: any) => {
        await page.goto("/terms");
        await page.getByRole("heading", { name: "Terms of Service" }).waitFor();
      },
    },
    {
      name: "legacy addresses 301 to the new ones",
      run: async (page: any) => {
        const origin = new URL(page.url()).origin;

        for (const [from, to] of [
          ["/login", "/signin"],
          ["/favourites/tracks", "/top/tracks"],
          ["/favourites/albums", "/top/albums"],
          ["/export", "/library"],
          ["/account", "/settings"],
          ["/discover", "/"],
        ] as const) {
          // The page context follows redirects, so ask for the raw response.
          const response = await page
            .context()
            .request.get(`${origin}${from}`, { maxRedirects: 0 });

          assert.equal(response.status(), 301, from);
          assert.equal(response.headers()["location"], to, from);
        }
      },
    },
    {
      name: "a protected page sends a signed-out visitor to sign-in",
      run: async (page: any) => {
        await page.goto("/library", { waitUntil: "commit" });
        assert.equal(new URL(page.url()).pathname, "/signin");
        assert.match(page.url(), /return=%2Flibrary/);
      },
    },
    {
      name: "unknown URL while signed out shows the public 404",
      run: async (page: any) => {
        const response = await page.goto("/this-page-does-not-exist");
        assert.equal(response?.status(), 404);
        await page
          .getByRole("heading", { name: "This page left no trace." })
          .waitFor();
        await page.getByRole("link", { name: "Privacy", exact: true }).first().waitFor();
        await page.getByRole("link", { name: /Go to the home page/ }).waitFor();
      },
    },
    {
      name: "public pages fit 320px at 200% text",
      run: async (page: any) => {
        for (const [path, heading] of [
          ["/", /Keep a full history of your listening/i],
          ["/signin", /Pick up where your listening/i],
          ["/privacy", "Privacy policy"],
        ] as const) {
          await page.setViewportSize({ width: 320, height: 800 });
          await page.goto(path);
          await page.getByRole("heading", { name: heading }).waitFor();
          await setFontScale(page, 200);
          await assertNoHorizontalOverflow(page, `${path} 320 200%`);
          await setFontScale(page, 100);
        }
      },
    },
    {
      name: "robots.txt is served with the sitemap reference",
      run: async (page: any) => {
        const response = await page.goto("/robots.txt");
        assert.equal(response?.status(), 200);
        assert.match(await page.locator("body").innerText(), /Sitemap:/i);
      },
    },
  ],
};
