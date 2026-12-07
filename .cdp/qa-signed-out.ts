import assert from "node:assert/strict";

import { assertNoHorizontalOverflow, setFontScale } from "./fixtures.ts";

export default {
  title: "QA: signed-out pages, policies and crawler files",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "sign-in page renders the pitch and connect action",
      run: async (page: any) => {
        await page.goto("/login");
        await page.getByRole("heading", { name: /Listen\./ }).waitFor();
        await page.getByRole("button", { name: /CONNECT SPOTIFY/i }).first().waitFor();
        await assertNoHorizontalOverflow(page, "login desktop");
        assert.match(await page.title(), /Spotistats/);
      },
    },
    {
      name: "privacy policy is public and readable",
      note: "No signed-in shell or redirect: the policy route renders on its own.",
      run: async (page: any) => {
        await page.goto("/privacy");
        await page.getByRole("heading", { name: "Privacy Policy" }).waitFor();
        assert.match(await page.locator("main").innerText(), /Where it is stored/i);
        assert.equal(new URL(page.url()).pathname, "/privacy");
      },
    },
    {
      name: "security policy links to the machine-readable file",
      run: async (page: any) => {
        await page.goto("/security");
        await page.getByRole("heading", { name: "Security Policy" }).waitFor();
        const link = page.getByRole("link", { name: "/.well-known/security.txt" });
        await link.scrollIntoViewIfNeeded();
        assert.equal(await link.getAttribute("rel"), "external");
      },
    },
    {
      name: "security.txt link leaves the SPA for the raw file",
      run: async (page: any) => {
        await page.getByRole("link", { name: "/.well-known/security.txt" }).click();
        await page.waitForURL("**/.well-known/security.txt");
        const text = await page.locator("body").innerText();
        assert.match(text, /Contact:/i);
        assert.match(text, /Expires:/i);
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
    {
      name: "unknown URL while signed out shows the public 404",
      note: "The 404 is public and carries the public header and footer, not the app shell.",
      run: async (page: any) => {
        await page.goto("/this-page-does-not-exist");
        await page.getByRole("heading", { name: "NOT FOUND" }).waitFor();
        assert.equal(new URL(page.url()).pathname, "/this-page-does-not-exist");
        await page.getByRole("link", { name: "SPOTISTATS", exact: true }).waitFor();
        await page.getByRole("link", { name: "Privacy", exact: true }).waitFor();
        await page.getByRole("link", { name: "Security", exact: true }).waitFor();
        await page.locator("footer").waitFor();
        assert.match(await page.locator("footer").innerText(), /Created by Oscar Beaumont/i);
        await page.getByRole("link", { name: "← Back to Spotistats", exact: true }).waitFor();
        const mainClass = await page.locator("main").getAttribute("class");
        assert.ok(!mainClass?.includes("app-main"), "public 404 keeps the app header padding");
      },
    },
    {
      name: "public 404 fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/this-page-does-not-exist");
        await page.getByRole("heading", { name: "NOT FOUND" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "404 320 200%");
      },
    },
    {
      name: "sign-in page fits a 390px phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/login");
        await page.getByRole("button", { name: /CONNECT SPOTIFY/i }).first().waitFor();
        await assertNoHorizontalOverflow(page, "login 390");
      },
    },
    {
      name: "sign-in page fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/login");
        await page.getByRole("button", { name: /CONNECT SPOTIFY/i }).first().waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "login 320 200%");
      },
    },
    {
      name: "privacy policy fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/privacy");
        await page.getByRole("heading", { name: "Privacy Policy" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "privacy 320 200%");
      },
    },
    {
      name: "security policy fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/security");
        await page.getByRole("heading", { name: "Security Policy" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "security 320 200%");
      },
    },
  ],
};
