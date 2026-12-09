import assert from "node:assert/strict";

import { assertNoHorizontalOverflow, setFontScale } from "./fixtures.ts";

/**
 * QA: the policy pages (T35).
 *
 * Privacy, security and terms are public and indexable. The legal frame has a
 * contents rail at 1440 and a disclosure at 390, a 760px measure, and the
 * YouTube API Services disclosures Google's verification asks for.
 */

const contentsLinks = async (page: any): Promise<number> =>
  page.locator('nav[aria-label="Contents"] a').count();

export default {
  title: "QA: privacy, security and terms",
  baseUrl: "http://127.0.0.1:5339",
  steps: [
    {
      name: "the privacy policy renders as a public legal page",
      run: async (page: any) => {
        await page.context().clearCookies();
        const response = await page.goto("/privacy");

        assert.equal(response?.status(), 200);
        await page.getByRole("heading", { name: "Privacy policy", level: 1 }).waitFor();
        assert.equal(
          await page.locator("header").count(),
          1,
          "the public header is not doubled",
        );
        assert.equal(await contentsLinks(page), 15);
        assert.equal(
          await page.getByText("Draft for review").count(),
          0,
          "the privacy policy is not marked as a draft",
        );
        await page.getByRole("heading", { name: "YouTube API Services" }).waitFor();

        const hrefs = await page
          .locator("main a")
          .evaluateAll((links: HTMLAnchorElement[]) => links.map((link) => link.href));

        assert.ok(hrefs.includes("https://www.youtube.com/t/terms"));
        assert.ok(hrefs.includes("https://policies.google.com/privacy"));
        assert.ok(hrefs.includes("https://myaccount.google.com/permissions"));
        await assertNoHorizontalOverflow(page, "privacy");
      },
    },
    {
      name: "the contents rail moves into a disclosure on a phone",
      run: async (page: any) => {
        const desktop = (page.viewportSize()?.width ?? 1440) >= 768;
        const rail = page.locator('nav[aria-label="Contents"]');
        const details = page.locator("main details");

        assert.equal(await rail.isVisible(), desktop);
        assert.equal(await details.isVisible(), !desktop);

        if (!desktop) {
          await details.locator("summary").click();
          await page.getByText("Contents · 15 sections").waitFor();
          await assertNoHorizontalOverflow(page, "privacy phone");
        }
      },
    },
    {
      name: "the security policy describes the hosting and encryption model",
      run: async (page: any) => {
        await page.goto("/security");
        await page.getByRole("heading", { name: "Security policy", level: 1 }).waitFor();
        const text = await page.locator("main").innerText();

        assert.match(text, /Cloudflare/);
        assert.match(text, /partitioned by account/);
        assert.match(text, /encrypted at rest/);
        assert.doesNotMatch(text, /SOC 2|ISO 27001/);
        assert.equal(await contentsLinks(page), 5);
        await assertNoHorizontalOverflow(page, "security");
      },
    },
    {
      name: "the terms page is public and names the third-party terms",
      run: async (page: any) => {
        await page.goto("/terms");
        await page.getByRole("heading", { name: "Terms of service", level: 1 }).waitFor();
        await page.getByText("Draft for review").waitFor();
        await page.getByRole("heading", { name: "Third-party services" }).waitFor();
        await assertNoHorizontalOverflow(page, "terms");
      },
    },
    {
      name: "a policy page fits 320px at 200% text",
      run: async (page: any) => {
        const size = page.viewportSize() ?? { width: 390, height: 844 };
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/privacy");
        await page.getByRole("heading", { name: "Privacy policy", level: 1 }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "privacy 320 200%");
        await setFontScale(page, 100);
        await page.setViewportSize(size);
      },
    },
  ],
};
