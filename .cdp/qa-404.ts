import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: the 404 (T35).
 *
 * An unknown path answers 404 on the server and renders the same friendly page
 * whether or not a session exists. A signed-in visitor keeps the app shell; a
 * signed-out one gets the public header and the sign-in actions.
 */

export default {
  title: "QA: the 404 page",
  baseUrl: "http://127.0.0.1:5340",
  steps: [
    {
      name: "an unknown URL answers 404 with a way home",
      run: async (page: any) => {
        await page.context().clearCookies();
        const response = await page.goto("/this-page-does-not-exist");

        assert.equal(response?.status(), 404);
        await page
          .getByRole("heading", { name: "This page left no trace.", level: 1 })
          .waitFor();
        await page.getByRole("link", { name: /Go to your overview/ }).waitFor();
        await page.getByRole("link", { name: "Sign in", exact: true }).first().waitFor();

        for (const label of ["Top music", "Library", "Privacy", "Terms", "Security"]) {
          await page.getByRole("link", { name: label, exact: true }).first().waitFor();
        }

        await assertNoHorizontalOverflow(page, "404");
      },
    },
    {
      name: "the public header carries sign-in and get started",
      run: async (page: any) => {
        await page.goto("/nope");
        const header = page.locator("header");

        await header.getByRole("link", { name: "Sign in", exact: true }).waitFor();
        await header.getByRole("link", { name: "Get started" }).waitFor();
        assert.equal(await page.getByRole("navigation", { name: "Main" }).count(), 0);
      },
    },
    {
      name: "a signed-in 404 keeps the app shell",
      run: async (page: any) => {
        await signIn(page);
        const response = await page.goto("/where-did-this-go");
        assert.equal(response?.status(), 404);
        await page
          .getByRole("heading", { name: "This page left no trace.", level: 1 })
          .waitFor();
        await page.getByRole("navigation", { name: "Main" }).waitFor();
        await assertNoHorizontalOverflow(page, "404 signed in");
      },
    },
    {
      name: "the actions go full width on a phone",
      run: async (page: any) => {
        await page.context().clearCookies();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/nope");
        await page
          .getByRole("heading", { name: "This page left no trace.", level: 1 })
          .waitFor();

        const widths = await page.evaluate(() => {
          const links = [...document.querySelectorAll("main a")].slice(0, 2);

          return links.map((link) => Math.round(link.getBoundingClientRect().width));
        });

        assert.ok(
          widths.every((width) => width >= 300),
          `the actions fill the phone width: ${widths.join(", ")}`,
        );
        await assertNoHorizontalOverflow(page, "404 390");
      },
    },
    {
      name: "the 404 fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/nope");
        await page
          .getByRole("heading", { name: "This page left no trace.", level: 1 })
          .waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "404 320 200%");
        await setFontScale(page, 100);
      },
    },
  ],
};
