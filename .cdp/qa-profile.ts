import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  demoDisplayName,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: the public profile and its share menu (T34).
 *
 * The page is server-rendered, so it cannot be stubbed at the network boundary
 * the way the app pages are. The development sign-in seeds a fake public
 * profile with a month of plays (1,734 listens, 83.9 hours, 96 artists), which
 * is what these screenshots and assertions run against.
 */

const username = { value: "" };

const pageMain = (page: any) => page.locator("main").last();

const heading = (page: any) => pageMain(page).locator("h1");

const responseOf = (page: any, path: string) =>
  page.evaluate(async (target: string) => {
    const response = await fetch(target);

    return {
      status: response.status,
      cache: response.headers.get("cache-control"),
      body: await response.text(),
    };
  }, path);

export default {
  title: "QA: public profile and sharing",
  baseUrl: "http://127.0.0.1:5335",
  steps: [
    {
      name: "renders the published profile with its totals and both lists",
      run: async (page: any) => {
        const name = await signIn(page, { publicProfile: "dana_plays" });

        assert.ok(name !== null, "the dev sign-in should seed a public profile");
        username.value = name;

        await page.goto(`/@${name}`);
        await heading(page).waitFor();

        assert.equal(await heading(page).innerText(), demoDisplayName);
        assert.match(
          await pageMain(page).innerText(),
          new RegExp(`@${name}`),
        );
        assert.match(await pageMain(page).innerText(), /Last 30 days|30 days/);
        assert.match(await pageMain(page).innerText(), /1,734/);
        assert.match(await pageMain(page).innerText(), /83\.9h/);
        assert.match(await pageMain(page).innerText(), /Top artists/);
        assert.match(await pageMain(page).innerText(), /Top tracks/);
        assert.match(await pageMain(page).innerText(), /All 96/);
        assert.match(
          await pageMain(page).innerText(),
          /Make your own on Spotistats/,
        );
        if ((page.viewportSize()?.width ?? 1440) >= 768) {
          assert.match(await pageMain(page).innerText(), /Updated/);
        }

        const lists = await page.evaluate(() => {
          const sections = [...document.querySelectorAll("main section")];

          return sections
            .map((section) => ({
              title: section.querySelector("h2")?.textContent ?? "",
              rows: section.querySelectorAll("ol > li").length,
            }))
            .filter((section) => section.rows > 0);
        });

        assert.deepEqual(
          lists.filter((list) => list.title === "Top artists" || list.title === "Top tracks"),
          [
            { title: "Top artists", rows: 5 },
            { title: "Top tracks", rows: 5 },
          ],
        );
      },
    },
    {
      name: "the ranked lists and the footer CTA sit below the fold",
      run: async (page: any) => {
        await page.goto(`/@${username.value}`);
        await heading(page).waitFor();
        // The app scrolls inside body rather than the document, so this is the
        // element that has to move for the CTA to be on screen.
        await page.evaluate(() =>
          document.scrollingElement?.scrollTo(0, document.scrollingElement.scrollHeight),
        );
        await page.waitForTimeout(250);
        await pageMain(page)
          .getByRole("heading", { name: "Make your own on Spotistats" })
          .waitFor();
        // Leave the page scrolled to the CTA: the step's screenshot is the
        // lower half, while step 1 shows the top of the page.
      },
    },
    {
      name: "publishes the profile's own card and canonical URL",
      run: async (page: any) => {
        const meta = await page.evaluate(() => {
          const content = (selector: string) =>
            document.querySelector(selector)?.getAttribute("content") ?? null;

          return {
            title: document.title,
            description: content('meta[name="description"]'),
            ogTitle: content('meta[property="og:title"]'),
            ogDescription: content('meta[property="og:description"]'),
            ogImage: content('meta[property="og:image"]'),
            twitterCard: content('meta[name="twitter:card"]'),
            twitterImage: content('meta[name="twitter:image"]'),
            canonical:
              document.querySelector('link[rel="canonical"]')?.getAttribute("href") ??
              null,
          };
        });

        const expectedTitle = `${demoDisplayName} (@${username.value}) — Spotistats listening stats`;

        assert.equal(meta.title, expectedTitle);
        assert.equal(meta.ogTitle, expectedTitle);
        assert.match(meta.description ?? "", /83\.9 hours, 1,734 plays and top artists/);
        assert.equal(meta.ogDescription, meta.description);
        assert.equal(meta.twitterCard, "summary_large_image");
        assert.match(meta.ogImage ?? "", /\/@dana[^/]*\/og\.png\?v=/);
        assert.equal(meta.twitterImage, meta.ogImage);
        assert.match(meta.canonical ?? "", new RegExp(`/@${username.value}$`));

        const card = await page.evaluate(async (src: string | null) => {
          if (src === null) return null;

          const path = new URL(src).pathname + new URL(src).search;
          const response = await fetch(path);
          const size = await new Promise<{ width: number; height: number }>(
            (resolve, reject) => {
              const image = new Image();
              image.onload = () =>
                resolve({
                  width: image.naturalWidth,
                  height: image.naturalHeight,
                });
              image.onerror = () => reject(new Error("the card did not load"));
              image.src = path;
            },
          );

          return {
            status: response.status,
            type: response.headers.get("content-type"),
            cache: response.headers.get("cache-control"),
            size,
          };
        }, meta.ogImage);

        assert.ok(card !== null);
        assert.equal(card.status, 200);
        assert.equal(card.type, "image/png");
        assert.match(card.cache ?? "", /immutable/);
        assert.deepEqual(card.size, { width: 1200, height: 630 });
      },
    },
    {
      name: "opens the share menu with every action and the owner's card",
      run: async (page: any) => {
        await page.addInitScript(() => {
          // Force the menu path: the Web Share API would otherwise hand the
          // page to the operating system in a browser that supports it.
          Object.defineProperty(navigator, "share", {
            value: undefined,
            configurable: true,
          });
        });
        await page.reload();
        await heading(page).waitFor();

        await page.getByRole("button", { name: "Share", exact: true }).click();

        const menu = page.getByRole("menu");
        await menu.waitFor();
        // Let the popup's enter transition finish so the screenshot is the
        // settled panel rather than a scaled-in frame.
        await page.waitForTimeout(350);

        const text = await menu.innerText();

        for (const label of [
          "Copy link",
          "Share to X",
          "Bluesky",
          "Threads",
          "Facebook",
          "Reddit",
          "WhatsApp",
          "Email",
          "Download image",
        ]) {
          assert.match(text, new RegExp(label));
        }

        assert.match(text, new RegExp(`spotistats\.otbeaumont\.me/@${username.value}`));
        assert.match(text, /Anyone with the link can open this page/);
      },
    },
    {
      name: "copying the link reports a toast",
      run: async (page: any) => {
        const granted = page.context().grantPermissions?.([
          "clipboard-read",
          "clipboard-write",
        ]);

        if (granted !== undefined) await granted;

        await page.getByRole("menuitem", { name: /Copy link/ }).click();

        const toast = page.getByRole("status").filter({ hasText: /copied|copy the link/i });
        await toast.first().waitFor({ timeout: 5_000 });
        assert.match(await toast.first().innerText(), /link/i);
      },
    },
    {
      name: "the owner can share from the overview",
      run: async (page: any) => {
        await page.goto("/overview");

        // The overview carries the same action on both sizes: in the action
        // row on desktop and beside the story link on a phone.
        const overviewShare = page.getByRole("button", {
          name: "Share",
          exact: true,
        });

        await overviewShare.first().waitFor({ timeout: 10_000 });
        assert.equal(await overviewShare.first().isVisible(), true);
        await assertNoHorizontalOverflow(page, "overview with share 390");
      },
    },
    {
      name: "the owner can share from settings",
      run: async (page: any) => {
        await page.goto("/settings/profile");
        const share = page.getByRole("button", { name: "Share", exact: true });

        await share.waitFor({ timeout: 10_000 });
        assert.equal(await share.isVisible(), true);
        // T33's settings screen owns the copy ("Share your profile") and the
        // Copy link action beside it; opening the menu proves the same share
        // surface T34 built is wired into this screen.
        await page.getByRole("button", { name: "Copy link" }).waitFor();
        await share.click();
        const menu = page.getByRole("menu");

        await menu.waitFor();
        assert.match(await menu.innerText(), /Share your profile/);
      },
    },
    {
      name: "honours the owner's hidden blocks in the page and its meta tags",
      run: async (page: any) => {
        await page.goto(`/@${username.value}`);
        await heading(page).waitFor();

        const update = (patch: object) =>
          page.evaluate(async (body: object) => {
            const response = await fetch("/api/profile", {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            });

            return response.status;
          }, patch);

        assert.equal(await update({ showTopTracks: false }), 200);
        await page.reload();
        await heading(page).waitFor();

        assert.doesNotMatch(await pageMain(page).innerText(), /Top tracks/);
        const description = await page
          .locator('meta[name="description"]')
          .first()
          .getAttribute("content");

        assert.match(description ?? "", /top artists/);
        assert.doesNotMatch(
          (await page.locator('meta[name="description"]').getAttribute("content")) ?? "",
          /top tracks/,
        );

        assert.equal(
          await update({
            showTotals: false,
            showTopArtists: false,
            showTopTracks: false,
          }),
          200,
        );
        await page.reload();
        await heading(page).waitFor();

        const text = await pageMain(page).innerText();

        assert.doesNotMatch(text, /1,734/);
        assert.doesNotMatch(text, /Top artists/);
        assert.doesNotMatch(text, /Top tracks/);
        assert.equal(
          (await page.locator('meta[name="description"]').getAttribute("content")) ?? "",
          `${demoDisplayName} on Spotistats.`,
        );

        assert.equal(
          await update({
            isPublic: true,
            showTotals: true,
            showTopArtists: true,
            showTopTracks: true,
          }),
          200,
        );
      },
    },
    {
      name: "a renamed profile redirects its old name permanently",
      note: "A name held by the old address answers 301 to the new one, so a shared link keeps working for 30 days.",
      run: async (page: any) => {
        const before = await signIn(page, {
          displayName: "Rename Person",
          publicProfile: `t39r${Date.now().toString(36).slice(-5)}`,
        });

        assert.ok(before !== null);

        const after = `${before}b`;
        const renamed = await page.evaluate(async (name: string) => {
          const response = await fetch("/api/profile/username", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ username: name }),
          });

          return { status: response.status, body: await response.json() };
        }, after);

        assert.equal(renamed.status, 200);

        // Anonymous, so the redirect cannot be the owner's own view.
        await page.context().clearCookies();

        const moved = await page.request.get(
          new URL(`/@${before}`, page.url()).href,
          { maxRedirects: 0 },
        );

        assert.equal(moved.status(), 301);
        assert.equal(moved.headers()["location"], `/@${after}`);

        // The new address is the live page.
        const live = await responseOf(page, `/@${after}`);
        assert.equal(live.status, 200);
        assert.match(live.body, new RegExp(`@${after}`));
      },
    },
    {
      name: "a private profile and an unknown name are the same 404",
      run: async (page: any) => {
        const privateName = await signIn(page, {
          displayName: "Private Person",
          publicProfile: "private_qa",
          profilePublic: false,
        });

        assert.ok(privateName !== null);

        // Anonymous from here: the comparison must not see the owner's header.
        await page.context().clearCookies();

        const unknown = "/@nobody_at_all_qa";
        const privateResponse = await responseOf(page, `/@${privateName}`);
        const unknownResponse = await responseOf(page, unknown);

        assert.equal(privateResponse.status, 404);
        assert.equal(unknownResponse.status, 404);
        assert.equal(privateResponse.cache, "no-store");
        assert.equal(unknownResponse.cache, "no-store");
        assert.match(
          privateResponse.body,
          /<h1[^>]*>This page left no trace\.<\/h1>/,
        );
        assert.match(
          unknownResponse.body,
          /<h1[^>]*>This page left no trace\.<\/h1>/,
        );
        assert.doesNotMatch(privateResponse.body, /Private Person/);

        // Only the name in the canonical URL may differ: the visible page, its
        // status and its cache policy are the same response.
        const normalized = privateResponse.body
          .replaceAll(`/@${privateName}`, unknown)
          .replaceAll(privateName, "nobody_at_all_qa");

        assert.equal(normalized, unknownResponse.body);

        // The same page as a document, hydrated in the browser: the miss
        // branch must hydrate against the server's 404, not crash the shell.
        await page.goto(unknown);
        await pageMain(page)
          .getByRole("heading", { name: "This page left no trace." })
          .waitFor();
        assert.match(await pageMain(page).innerText(), /may be old/);
        assert.doesNotMatch(await pageMain(page).innerText(), /System error/);
      },
    },
    {
      name: "an anonymous visit is publicly cacheable",
      run: async (page: any) => {
        const response = await responseOf(page, `/@${username.value}`);

        assert.equal(response.status, 200);
        assert.match(response.cache ?? "", /^public, max-age=60/);
        assert.match(response.body, /1,734/);
        assert.match(response.body, /Make your own on Spotistats/);

        // Show the signed-out header the reference draws: Sign in and the
        // "Make your own" action, not the owner's "Your overview".
        await page.goto(`/@${username.value}`);
        await heading(page).waitFor();
        assert.match(await pageMain(page).innerText(), /Make your own on Spotistats/);
      },
    },
    {
      name: "the page holds at 200% text on a phone",
      run: async (page: any) => {
        if ((page.viewportSize()?.width ?? 1440) >= 768) return;

        await page.goto(`/@${username.value}`);
        await heading(page).waitFor();
        await setFontScale(page, 200);
        await page.waitForTimeout(250);

        await assertNoHorizontalOverflow(page, "public profile 390 at 200% text");
        assert.match(await pageMain(page).innerText(), /1,734/);
      },
    },
  ],
};
